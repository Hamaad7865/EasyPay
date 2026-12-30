package com.restopos.core.data

import com.restopos.core.database.free
import com.restopos.core.database.left
import android.content.Context
import androidx.room.withTransaction
import com.restopos.core.common.Uuid7
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptLineEntity
import com.restopos.core.database.ReceiptPaymentEntity
import com.restopos.core.database.CustomerEntity
import com.restopos.core.database.TicketEntity
import com.restopos.core.database.TicketLineEntity
import com.restopos.core.database.TicketLineModEntity
import com.restopos.core.database.TicketLineTaxEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.guest.OptionRules
import com.restopos.core.sync.SessionStore
import com.restopos.core.sync.pushNow
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject
import javax.inject.Singleton

data class PayInput(
    val paymentTypeId: String,
    val amount: Long,
    val tendered: Long? = null,
    val change: Long = 0,
    val reference: String? = null,
    // what the receipt calls it, when that is not the payment type's name
    val label: String? = null,
)

data class DiscountPick(
    val discountId: String? = null,
    val type: String = "amount",
    val value: Long = 0,
    val name: String = "Discount",
    // who approved it, when the person at the register may not give it
    val approvedBy: String? = null,
    // the customer's loyalty points, spent (0128): always last, an amount, and
    // not a discount the shop gives, so it needs nobody's right to discount
    val points: Boolean = false,
)

// An add-on picked for a line. qty: how many of it (three sausages); price:
// what they add to the line in all, so for three at Rs 50 it is Rs 150.
// An add-on picked for an item: price is what it adds to ONE of the item (its
// own price times qty, how many of it); the line holds it for each of the
// item it has (Calc.addonForLine, server 0123).
data class ModPick(val id: String, val name: String, val price: Long, val qty: Int = 1)

// Ticket writes (spec 5.2): data row + outbox row in ONE Room transaction,
// then an immediate push when online. Screens never call the network.
// Qty edits void + re-add with a reason (no silent rewrites; sent lines print
// a void slip in Phase 3). Refunds arrive with the Phase 4 manager PIN.
@Singleton
class TicketRepository @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val staff: StaffSession,
    // what takes an order or moves money waits for the day and a clocked-in person (SellGate)
    private val sell: SellCheck,
    private val docs: DocBuilder,
    private val screenKick: com.restopos.core.kitchen.ScreenKick,
    private val mra: com.restopos.core.mra.MraIssuer,
    @ApplicationContext private val context: Context,
) {
    private suspend fun ctx(): Triple<String, String, String> {
        val store = session.storeId() ?: error("no store")
        val device = session.deviceId() ?: error("no device")
        val tenant = session.tenantId() ?: error("no tenant")
        return Triple(tenant, store, device)
    }

    // every op carries who was signed in at the till when it was made; one that
    // takes an order or moves money waits for the gate (SellCheck)
    private suspend fun op(type: String, payload: JsonObject): com.restopos.core.database.OutboxEntity {
        sell.check(type)
        return com.restopos.core.database.OutboxEntity(Uuid7.next(), type, payload.toString(), employee_id = staff.id())
    }

    suspend fun activeTicket(): TicketEntity? {
        val id = session.activeTicket() ?: return null
        return db.tickets().ticket(id)?.takeIf { it.status == "open" }
    }

    // One order made at a time. "Find the open order, else make one" read
    // and wrote with nothing between, so two quick taps at the start of a sale
    // (or on a free table) made two orders, each with half the food. The
    // second now waits and finds the first. Held only while an order is being
    // made, never across a transaction someone else is waiting on: the order
    // already there is taken without it.
    private val opening = Mutex()

    suspend fun ensureTicket(): TicketEntity {
        activeTicket()?.let { return it }
        return opening.withLock { activeTicket() ?: makeTicket() }
    }

    private suspend fun makeTicket(): TicketEntity {
        val (tenant, store, _) = ctx()
        val id = Uuid7.next()
        // the table picked on the floor plan, if this order is for one
        val table = session.pendingTable()
        // what is added to an order already paid (addTo)
        val editText = session.pendingEdit()
        val edit = editText?.let { runCatching { Json.decodeFromString<EditNote>(it) }.getOrNull() }
        val covers = session.pendingCovers()
        // and the order type picked when it was started (Dine in, Take away)
        val type = session.pendingDining()?.let { db.ops().dining(it) }?.takeIf { it.deleted_at == null } ?: if (table != null) dineType() else null
        val dining = type?.id
        val kind = type?.kind ?: if (table != null) "dine" else "counter"
        // An order with no table is known by its customer number
        // (CustomerNumber): one count on this till, back to 01 once its day is
        // closed, never one an open order is already called by. A takeaway or
        // delivery also goes on the board: new, and due when the kitchen has had its time.
        val no = if (table == null) {
            val held = CustomerNumber.held(db.tickets().openOrderNumbers(store))
            // what is added to an order already paid is called by the number its customer was given
            edit?.no?.takeIf { CustomerNumber.digits(it)?.toIntOrNull().let { n -> n != null && n !in held } }?.let { CustomerNumber.relabel(it, series(kind)) }
                ?: CustomerNumber.label(series(kind), CustomerNumber.next(held) { session.nextCustomer() })
        } else null
        val board = kind == "takeaway" || kind == "delivery"
        val due = if (board) System.currentTimeMillis() + PosSettings.parse(db.ops().settings()).prepMinutes * 60_000L * (if (kind == "delivery") 2 else 1) else null
        db.withTransaction {
            db.tickets().upsertTicket(TicketEntity(
                id, tenant, store, table_id = table, dining_option_id = dining, covers = covers, opened_by = staff.id(),
                order_no = no, due_at = due, stage = if (board) "new" else null, source = if (board) "Counter" else null,
                name = edit?.name, phone = edit?.phone, address = edit?.address, customer_id = edit?.customer,
            ))
            db.outbox().enqueue(op("ticket.create", buildJsonObject {
                put("id", id); put("store_id", store); table?.let { put("table_id", it) }; covers?.let { put("covers", it) }
                dining?.let { put("dining_option_id", it) }
                no?.let { put("order_no", it) }
                if (board) { put("stage", "new"); put("source", "Counter"); due?.let { put("due_at", java.time.Instant.ofEpochMilli(it).toString()) } }
            }))
            // who it is for, as a change of its details: what every server takes
            if (edit != null && listOfNotNull(edit.name, edit.phone, edit.address, edit.customer).isNotEmpty()) db.outbox().enqueue(op("ticket.update_meta", buildJsonObject {
                put("ticket_id", id)
                edit.name?.let { put("name", it) }; edit.phone?.let { put("phone", it) }; edit.address?.let { put("address", it) }
                edit.customer?.let { put("customer_id", it) }
            }))
        }
        if (editText != null) session.setEdit(id, editText)
        session.setActiveTicket(id)
        session.setPendingTable(null)
        session.setPendingDining(null)
        pushNow(context)
        return db.tickets().ticket(id)!!
    }

    // the letter an order's number starts with
    private fun series(kind: String) = when (kind) { "takeaway" -> "A"; "delivery" -> "D"; else -> "C" }

    // the order type of an order served at a table
    private suspend fun dineType() = db.catalog().diningOptions().let { all ->
        all.firstOrNull { it.kind == "dine" && it.is_default } ?: all.firstOrNull { it.kind == "dine" } ?: all.firstOrNull { it.needs_table }
    }

    // Seating a table: the order is opened there and then, with its guests, so
    // the floor shows the table taken and how long it has been. A table that
    // already has an order gets that order back.
    suspend fun seat(tableId: String, covers: Int): Result<TicketEntity> = runCatching { opening.withLock { seatNow(tableId, covers) } }

    private suspend fun seatNow(tableId: String, covers: Int): TicketEntity = run {
        session.setPendingTable(null)
        session.setPendingDining(null)
        db.tickets().openTicketForTable(tableId)?.let { session.setActiveTicket(it.id); return@run it }
        val (tenant, store, _) = ctx()
        val id = Uuid7.next()
        val dining = dineType()?.id
        val row = TicketEntity(id, tenant, store, table_id = tableId, dining_option_id = dining, covers = covers.coerceIn(1, 99), opened_by = staff.id())
        db.withTransaction {
            db.tickets().upsertTicket(row)
            db.outbox().enqueue(op("ticket.create", buildJsonObject {
                put("id", id); put("store_id", store); put("table_id", tableId); put("covers", row.covers)
                dining?.let { put("dining_option_id", it) }
            }))
        }
        session.setActiveTicket(id)
        pushNow(context)
        row
    }

    // Where a takeaway or delivery is on the board, and who is bringing it.
    // Works on an order that is already paid: it is collected later.
    suspend fun setStage(ticketId: String, stage: String, rider: String? = null): Result<Unit> = runCatching {
        db.withTransaction {
            db.service().setStage(ticketId, stage, System.currentTimeMillis())
            if (rider != null) db.service().setRider(ticketId, rider.ifBlank { null })
            db.outbox().enqueue(op("ticket.stage", buildJsonObject { put("ticket_id", ticketId); put("stage", stage); rider?.let { put("rider", it) } }))
        }
        pushNow(context)
    }

    suspend fun setRider(ticketId: String, rider: String): Result<Unit> = runCatching {
        db.withTransaction {
            db.service().setRider(ticketId, rider.ifBlank { null })
            db.outbox().enqueue(op("ticket.stage", buildJsonObject { put("ticket_id", ticketId); put("rider", rider) }))
        }
        pushNow(context)
    }

    // when a takeaway is wanted; moved a few minutes at a time from the board
    suspend fun setDue(ticketId: String, at: Long): Result<Unit> = runCatching {
        db.withTransaction {
            db.service().setDue(ticketId, at)
            db.outbox().enqueue(op("ticket.stage", buildJsonObject { put("ticket_id", ticketId); put("due_at", java.time.Instant.ofEpochMilli(at).toString()) }))
        }
        pushNow(context)
    }

    // The time turned to on the clock while the order is taken. Choosing one
    // on an order with nothing on it yet makes the order, as typing a name does.
    suspend fun setPickup(at: Long): Result<Unit> = runCatching { setDue(ensureTicket().id, at).getOrThrow() }

    // The bill was printed for the table (or the table was added to since).
    suspend fun setBill(ticketId: String, at: Long?): Result<Unit> = runCatching {
        val t = db.tickets().openTicket(ticketId) ?: return@runCatching
        if ((t.bill_at == null) == (at == null)) return@runCatching
        db.withTransaction {
            db.service().setBill(ticketId, at)
            db.outbox().enqueue(op("ticket.update_meta", buildJsonObject {
                put("ticket_id", ticketId)
                if (at == null) put("bill_at", JsonNull) else put("bill_at", java.time.Instant.ofEpochMilli(at).toString())
            }))
        }
        pushNow(context)
    }

    // Who a takeaway is for and how to reach them. The name does not take the
    // order off anything: it has no table.
    suspend fun setContact(name: String? = null, phone: String? = null, address: String? = null): Result<Unit> =
        updateMeta({ it.copy(name = if (name != null) name.ifBlank { null } else it.name, phone = if (phone != null) phone.ifBlank { null } else it.phone,
            address = if (address != null) address.ifBlank { null } else it.address) }) {
            name?.let { put("name", it) }; phone?.let { put("phone", it) }; address?.let { put("address", it) }
        }

    // Changes what kind of order this is (counter, takeaway, delivery). One
    // that becomes a takeaway goes on the board; one that stops being one
    // comes off it.
    suspend fun setType(optionId: String): Result<Unit> = runCatching {
        val type = db.ops().dining(optionId) ?: error("That order type is gone")
        val t = activeTicket()
        if (t == null) {
            // what is being added to a paid order is still that, whatever kind it is made
            val edit = session.pendingEdit()
            session.setPendingDining(optionId)
            session.setPendingEdit(edit)
            return@runCatching
        }
        setDining(optionId).getOrThrow()
        val board = type.kind == "takeaway" || type.kind == "delivery"
        val sent = db.tickets().lines(t.id).first().any { it.sent_to_kitchen_at != null }
        // The number's letter says what kind of order it is. One whose kind
        // changes before the kitchen has had anything takes the letter of its
        // new kind and keeps its number (C-07 becomes A-07): it is the number
        // the customer was given. Once the kitchen knows it, or part of it is
        // paid, it stays as it is.
        val letter = series(type.kind)
        val was = t.order_no
        if (t.table_id == null && was != null && !was.startsWith("$letter-") && !sent && db.receipts().paidForTicket(t.id) == 0L) {
            val no = CustomerNumber.relabel(was, letter)
            updateMeta({ it.copy(order_no = no) }) { put("order_no", no) }.getOrThrow()
        }
        // An open order that is a takeaway belongs on the board, also one that
        // was a takeaway, became a counter sale (which took it off) and is a
        // takeaway again. It goes where its kitchen tickets say it is.
        if (board && (t.stage == null || t.stage == "done")) {
            setStage(t.id, if (!sent) "new" else if (db.service().kdsOpenFor(t.id) == 0) "ready" else "kitchen").getOrThrow()
            if (t.due_at == null) {
                setDue(t.id, System.currentTimeMillis() + PosSettings.parse(db.ops().settings()).prepMinutes * 60_000L * (if (type.kind == "delivery") 2 else 1)).getOrThrow()
            }
        }
        if (!board && t.stage != null && t.stage != "done") setStage(t.id, "done").getOrThrow()
    }

    // Parks the current order (it stays open, under Orders) and leaves the
    // register empty. The next item tapped opens a new order.
    suspend fun newTicket() {
        session.clearActiveTicket()
        session.setPendingTable(null)
        session.setPendingDining(null)
    }

    // A new order of a given type: the register is left empty and the type is
    // remembered for when the first item creates the order.
    suspend fun startOrder(diningId: String?) {
        newTicket()
        session.setPendingDining(diningId)
    }

    // The order type a counter sale is: the back office's counter one, else
    // the first that needs no table and is not a takeaway or a delivery.
    suspend fun counterTypeId(): String? {
        val types = db.catalog().diningOptions()
        return (types.firstOrNull { it.kind == "counter" } ?: types.firstOrNull { !it.needs_table && it.kind != "takeaway" && it.kind != "delivery" })?.id
    }

    // The note of an order that changes one already paid, for the order on the
    // register or about to be started; null for any other (EditNote).
    val edit: Flow<EditNote?> = session.editFlow.map { raw -> raw?.let { runCatching { Json.decodeFromString<EditNote>(it) }.getOrNull() } }

    // Adding to an order that is paid. A paid receipt cannot take a line, so
    // what is added is an order of its own: the kitchen gets only that, and
    // the customer pays only for it. It is the same kind of order for the same
    // customer, under the same number while that is still today's (`today`),
    // and at the same table when nobody else sits there. An order that still
    // has a bill to pay is simply opened: what is added goes on it.
    // credit: what was taken off and is still in the drawer, and by which type.
    suspend fun addTo(ticketId: String, today: Boolean, credit: Long = 0, by: String? = null, byId: String? = null): Result<Unit> = runCatching {
        sell.check("ticket.create")
        val was = db.tickets().ticket(ticketId) ?: error("That order is no longer on this tablet. Start a new order for what is added.")
        val table = was.table_id?.let { db.tables().table(it) }
        val label = table?.let { com.restopos.core.common.tableLabel(it.name) }
        val note = EditNote(
            order = label ?: CustomerNumber.digits(was.order_no)?.let { "order $it" } ?: was.name ?: "the first order",
            no = was.order_no.takeIf { today }, customer = was.customer_id, name = was.name, phone = was.phone, address = was.address, credit = credit, by = by, byId = byId,
        )
        session.setPendingDiscount(null)
        if (was.status == "open") {
            select(ticketId)
            session.setEdit(ticketId, Json.encodeToString(note))
            return@runCatching
        }
        val free = table != null && db.tickets().openTicketForTable(table.id) == null
        // the table has other guests by now: a counter order that says which table it was for
        startOrder(if (table != null && !free) counterTypeId() else was.dining_option_id)
        // no guests on it: they are counted on the first order
        if (free) session.setPendingTable(table!!.id)
        session.setPendingEdit(Json.encodeToString(if (table != null && !free) note.copy(name = was.name ?: label) else note))
    }

    // Same again: a new order with the items of one that was made, at what
    // they cost now. What is off the menu or sold out is left off, and named
    // in what comes back. Nothing of whose order it was is kept: it may be
    // for the next customer.
    suspend fun sameAgain(ticketId: String, lineIds: Set<String>): Result<List<String>> = runCatching {
        sell.check("ticket.create")
        val was = db.tickets().ticket(ticketId) ?: error("That order is no longer on this tablet")
        val lines = db.tickets().allLines(ticketId).filter { it.id in lineIds }
        require(lines.isNotEmpty()) { "That order is no longer on this tablet" }
        val left = ArrayList<String>()
        val ready = lines.mapNotNull { l ->
            val item = l.item_id?.let { db.catalog().item(it) }?.takeIf { it.deleted_at == null && it.is_available && l.variant_id == null }
            if (item == null) { left += l.name_snapshot; return@mapNotNull null }
            val offered = db.catalog().modifiersForItem(item.id).associateBy { it.id }
            val picks = db.tickets().lineMods(l.id).mapNotNull { m ->
                val now = offered[m.modifier_id]
                if (now == null) { left += "${m.name_snapshot} (${l.name_snapshot})"; null } else ModPick(now.id, now.name, now.price * m.qty, m.qty)
            }
            Triple(l, item, picks)
        }
        require(ready.isNotEmpty()) { "Nothing of that order can be sold now: ${left.joinToString(", ")}" }
        val kind = was.dining_option_id?.let { db.ops().dining(it) }?.takeIf { it.deleted_at == null }
        session.setPendingDiscount(null)
        startOrder(if (kind == null || kind.kind == "dine" || was.table_id != null) counterTypeId() else kind.id)
        ready.forEach { (l, item, picks) -> addItem(item.id, l.qty, picks, l.note, price = l.unit_price.takeIf { item.open_price }).onFailure { left += l.name_snapshot } }
        left
    }

    // Brings a parked order back onto the register.
    suspend fun select(ticketId: String) {
        if (db.tickets().openTicket(ticketId) != null) {
            session.setActiveTicket(ticketId)
            session.setPendingTable(null)
            session.setPendingDining(null)
        }
    }

    // Tapping a table on the floor plan. Its open order comes back onto the
    // register; a free table is remembered, and the order is created on it
    // when the first item is added (so a table opened by mistake leaves
    // nothing behind).
    suspend fun openTable(tableId: String, guests: Int? = null) {
        val open = db.tickets().openTicketForTable(tableId)
        if (open != null) {
            session.setActiveTicket(open.id)
            session.setPendingTable(null)
        } else {
            session.clearActiveTicket()
            session.setPendingTable(tableId, guests)
        }
    }

    // Moves the order on the register to another table.
    suspend fun moveToTable(tableId: String): Result<Unit> = runCatching {
        val t = activeTicket()
        if (t == null) { session.setPendingTable(tableId); return@runCatching }
        db.withTransaction {
            db.tickets().upsertTicket(t.copy(table_id = tableId, updated_at = System.currentTimeMillis()))
            db.outbox().enqueue(op("ticket.update_meta", buildJsonObject { put("ticket_id", t.id); put("table_id", tableId) }))
        }
        db.tables().table(tableId)?.name?.let { relabelKitchen(t.id, it) }
        pushNow(context)
    }

    // The kitchen is told where an order's food goes now: on this till's
    // Kitchen screen, and on every kitchen screen, which holds a frozen copy
    // of each ticket and is sent it again under the new name (Parts.relabeled;
    // it keeps the cooks' ticks). The cooks' screen still said "Table 3" when
    // the guests had moved to table 8.
    private suspend fun relabelKitchen(ticketId: String, label: String) {
        val open = db.service().kdsOpenOf(ticketId)
        if (open.isEmpty()) return
        db.withTransaction {
            db.service().relabelKds(ticketId, label)
            val again = open.flatMap { db.service().partsOf(it.id) }.mapNotNull { com.restopos.core.kitchen.Parts.relabeled(it, label) }
            if (again.isNotEmpty()) db.service().upsertParts(again)
        }
        screenKick.now()
    }

    // One order put onto another, so the two are one bill: two tables that
    // pay together. Everything on the first goes onto the second (what the
    // kitchen has not had stays not sent), its guests are added, its seats
    // are numbered on after the second's, and it is closed and lets go of its
    // table. The second keeps its table, its waiter and its time; the bill
    // printed for it before is no longer its bill. The server does exactly
    // the same (0062), and asks for the same permission. An order that is
    // partly paid cannot be merged away; the other can be put onto it.
    suspend fun merge(fromId: String, intoId: String, by: StaffMember? = null): Result<TicketEntity> = runCatching {
        require(fromId != intoId) { "Pick another order" }
        val from = db.tickets().openTicket(fromId) ?: error("That order is no longer open")
        val into = db.tickets().openTicket(intoId) ?: error("The order to join is no longer open")
        require(db.tickets().allLines(fromId).none { it.paid && it.voided_at == null }) {
            "Part of this order is already paid, so it cannot be moved onto another. Put the other order onto this one instead."
        }
        staff.allow("ticket.split_merge", "put two orders on one bill", by)
        val after = maxOf(into.covers ?: 0, db.tickets().maxSeat(intoId) ?: 0)
        val guests = if (into.covers == null && from.covers == null) null else minOf((into.covers ?: 0) + (from.covers ?: 0), 99)
        val now = System.currentTimeMillis()
        val joined = into.copy(covers = guests, bill_at = null, updated_at = now)
        val label = into.table_id?.let { db.tables().table(it)?.name } ?: into.order_no ?: into.name ?: "Counter"
        db.withTransaction {
            db.tickets().moveLines(fromId, intoId, after)
            db.service().moveKds(fromId, intoId, label)
            db.tickets().upsertTicket(joined)
            db.tickets().upsertTicket(from.copy(status = "cancelled", table_id = null, stage = from.stage?.let { "done" }, updated_at = now))
            db.outbox().enqueue(op("ticket.merge", buildJsonObject {
                put("into_ticket_id", intoId)
                put("from_ticket_ids", buildJsonArray { add(fromId) })
                staff.approvedBy("ticket.split_merge", by)?.let { put("approved_by", it) }
            }))
        }
        if (session.activeTicket() == fromId) session.setActiveTicket(intoId)
        // the kitchen screens' copies of what was moved say where it goes now
        relabelKitchen(intoId, label)
        pushNow(context)
        joined
    }

    // Order details kept on the ticket: tab name, guests, dining option. Same
    // rule as every write: the row and its outbox op in one transaction.
    private suspend fun updateMeta(change: (TicketEntity) -> TicketEntity, payload: JsonObjectBuilder.() -> Unit): Result<Unit> =
        runCatching {
            val t = ensureTicket()
            db.withTransaction {
                db.tickets().upsertTicket(change(t).copy(updated_at = System.currentTimeMillis()))
                db.outbox().enqueue(op("ticket.update_meta", buildJsonObject { put("ticket_id", t.id); payload() }))
            }
            pushNow(context)
        }

    // The tab name is the order's name, and what the guest's bill will carry.
    // Naming an order makes it a tab of its own: it leaves its table, and the
    // table is free for the next guests. An empty name only clears the name
    // (the server does the same).
    suspend fun setName(name: String): Result<Unit> {
        if (name.isBlank()) return updateMeta({ it.copy(name = null) }) { put("name", name) }
        session.setPendingTable(null) // a table picked but not yet ordered on
        return updateMeta({ it.copy(name = name, table_id = null) }) { put("name", name); put("table_id", JsonNull) }
    }
    suspend fun setCovers(guests: Int) = updateMeta({ it.copy(covers = guests) }) { put("covers", guests) }
    suspend fun setDining(optionId: String) = updateMeta({ it.copy(dining_option_id = optionId) }) { put("dining_option_id", optionId) }
    // a remark for the kitchen and the receipt ("no onions", "collect at 7")
    suspend fun setNote(note: String) = updateMeta({ it.copy(note = note.ifBlank { null }) }) { put("note", note) }
    // hands the order to another waiter
    suspend fun setWaiter(employeeId: String, approvedBy: String? = null) =
        updateMeta({ it.copy(opened_by = employeeId) }) { put("opened_by", employeeId); approvedBy?.let { put("approved_by", it) } }

    // who the order is for; null takes the customer off it
    suspend fun setCustomer(customerId: String?) =
        updateMeta({ it.copy(customer_id = customerId) }) { if (customerId == null) put("customer_id", JsonNull) else put("customer_id", customerId) }

    // An order given up: a table seated by mistake, or an order cancelled once
    // everything on it was taken off. It is closed for good, here and on the
    // server, and lets go of its table and of the board. Nothing is deleted.
    suspend fun cancelOrder(ticketId: String): Result<Unit> = runCatching {
        val t = db.tickets().openTicket(ticketId) ?: return@runCatching
        require(db.tickets().lines(ticketId).first().isEmpty()) { "Take the items off this order first" }
        db.withTransaction {
            db.tickets().upsertTicket(t.copy(status = "cancelled", table_id = null, stage = t.stage?.let { "done" }, updated_at = System.currentTimeMillis()))
            db.outbox().enqueue(op("ticket.cancel", buildJsonObject { put("ticket_id", ticketId) }))
        }
        if (session.activeTicket() == ticketId) session.clearActiveTicket()
        pushNow(context)
    }

    // A takeaway or delivery nobody came for. Paid: it leaves the board and
    // the sale stays as it is. Not paid: the order is closed with its items
    // left on it (they were cooked, and they say what it was) and what was
    // still to pay is written down, for the day closing to show as lost
    // (CashOps.period). That takes the permission to void what the kitchen
    // already has: an unpaid no-show is where cash could go missing. Said
    // again, or of an order already cancelled, it changes nothing.
    suspend fun noShow(ticketId: String, unpaid: Long, approver: StaffMember? = null): Result<Unit> = runCatching {
        val t = db.tickets().ticket(ticketId) ?: return@runCatching
        if (t.no_show_at != null || t.status == "cancelled") return@runCatching
        val open = t.status == "open"
        // Parts of the bill already taken on the payment screen are only
        // written down there until the bill is covered (PayViewModel): closing
        // the order now would lose them from every record.
        val taken = session.splitShares()?.let { kept -> runCatching { Json.parseToJsonElement(kept).jsonObject.containsKey(ticketId) }.getOrDefault(false) } ?: false
        require(!(open && taken)) { "Part of this bill is already taken. Finish the payment, or give it back, on the payment screen first." }
        if (open) staff.allow("sale.void_sent_line", "mark an unpaid order as a no-show", approver)
        val now = System.currentTimeMillis()
        val lost = if (open) unpaid.coerceAtLeast(0) else 0
        val device = session.deviceId()
        db.withTransaction {
            db.tickets().upsertTicket(t.copy(
                status = if (open) "cancelled" else t.status, table_id = if (open) null else t.table_id, stage = t.stage?.let { "done" },
                no_show_at = now, no_show_total = lost, no_show_by = staff.id(), updated_at = now,
            ))
            db.outbox().enqueue(op("ticket.cancel", buildJsonObject {
                put("ticket_id", ticketId)
                put("no_show", buildJsonObject {
                    put("total", lost); put("at", java.time.Instant.ofEpochMilli(now).toString())
                    device?.let { put("device_id", it) }
                })
                if (open) staff.approvedBy("sale.void_sent_line", approver)?.let { put("approved_by", it) }
            }))
        }
        if (session.activeTicket() == ticketId) session.clearActiveTicket()
        pushNow(context)
    }

    // Moves lines of the order on the register to another seat (null: the
    // table) and/or course. Paid and voided lines stay where they are.
    suspend fun placeLines(lineIds: List<String>, moveSeat: Boolean, seat: Int?, course: Int?): Result<Unit> = runCatching {
        val t = activeTicket() ?: error("No order is open")
        val rows = db.tickets().allLines(t.id).filter { lineIds.contains(it.id) && it.voided_at == null && !it.paid }
        require(rows.isNotEmpty()) { "Pick the items first" }
        db.withTransaction {
            db.tickets().upsertLines(rows.map { it.copy(seat = if (moveSeat) seat else it.seat, course = course ?: it.course) })
            db.outbox().enqueue(op("ticket.place_lines", buildJsonObject {
                put("ticket_id", t.id)
                put("line_ids", buildJsonArray { rows.forEach { add(it.id) } })
                if (moveSeat) { if (seat == null) put("seat", JsonNull) else put("seat", seat) }
                course?.let { put("course", it) }
            }))
        }
        pushNow(context)
    }

    // A customer made or changed on this till. It is on the tablet at once and
    // goes to the server and the other tills from there.
    // card (0128): the loyalty card's number, scanned or typed; blank takes it
    // off; null leaves the card as it is. A card another customer holds is
    // refused: a scan must find one person. Their points are never changed here.
    suspend fun saveCustomer(id: String?, name: String, phone: String, email: String, note: String, card: String? = null): Result<CustomerEntity> = runCatching {
        require(name.isNotBlank()) { "Type the customer's name" }
        val (tenant, _, _) = ctx()
        val was = id?.let { db.customers().customer(it) }
        val newCard = card?.let { LoyaltyRules.cleanCard(it).take(40).ifEmpty { null } }
        newCard?.let { c -> db.customers().byCard(c)?.takeIf { it.id != id }?.let { error("Card $c is ${it.name}'s already") } }
        val row = (was ?: CustomerEntity(id ?: Uuid7.next(), tenant, "")).copy(
            name = name.trim().take(120), phone = phone.trim().ifEmpty { null }, email = email.trim().ifEmpty { null }, note = note.trim().ifEmpty { null },
            card = if (card == null) was?.card else newCard,
        )
        db.withTransaction {
            db.customers().upsert(listOf(row))
            db.outbox().enqueue(op("customer.upsert", buildJsonObject {
                put("id", row.id); put("name", row.name)
                row.phone?.let { put("phone", it) }; row.email?.let { put("email", it) }; row.note?.let { put("note", it) }
                if (card != null) put("card", newCard ?: "")
            }))
        }
        pushNow(context)
        row
    }

    // The discount picked on the register and waiting for the payment: one of
    // the back office's, or one typed in ("custom:percent:10").
    // Whoever approved it follows an "@".
    suspend fun pendingDiscount(): DiscountPick? {
        val raw = session.pendingDiscount() ?: return null
        // kept with the order it was picked on: another order does not get it
        val saved = if (raw.contains('#')) { if (raw.substringBefore('#') != session.activeTicket()) return null; raw.substringAfter('#') } else raw
        val v = saved.substringBefore('@')
        val by = saved.substringAfter('@', "").ifEmpty { null }
        if (v.startsWith("custom:")) {
            val parts = v.split(':')
            val value = parts.getOrNull(2)?.toLongOrNull() ?: return null
            val percent = parts.getOrNull(1) == "percent"
            return DiscountPick(null, if (percent) "percent" else "amount", value, if (percent) "$value%" else com.restopos.core.common.Money.format(value), by)
        }
        return db.catalog().discount(v)?.takeIf { it.deleted_at == null }?.let { DiscountPick(it.id, it.type, it.value, it.name, by) }
    }
    suspend fun setPendingDiscount(d: DiscountPick?) {
        session.setPendingDiscount(d?.let { (session.activeTicket()?.let { t -> "$t#" } ?: "") + (it.discountId ?: "custom:${it.type}:${it.value}") + (it.approvedBy?.let { by -> "@$by" } ?: "") })
    }

    // Whether a member of staff, by id, may do something: for an approval
    // given earlier (a discount picked on the register, used at payment).
    private suspend fun may(employeeId: String?, permission: String): Boolean {
        val e = employeeId?.let { db.staff().employee(it) }?.takeIf { it.is_active && it.deleted_at == null } ?: return false
        val perms = e.role_id?.let { db.staff().role(it) }?.takeIf { it.deleted_at == null }?.permissions ?: return false
        return perms.contains("\"*\"") || perms.contains("\"$permission\"")
    }

    fun openTickets(store: String): Flow<List<TicketEntity>> = db.tickets().openTickets(store)
    fun ticketLines(ticket: String) = db.tickets().lines(ticket)
    fun receipts(store: String) = db.receipts().receipts(store)
    suspend fun receiptPayments(receipt: String) = db.receipts().payments(receipt)

    // Tap item: merge into a same-signature unsent line, else insert with tax
    // snapshots + validated modifier links. Availability is checked; live
    // stock counts arrive with inventory (Phase 9).
    // course: which course of the meal the line belongs to (table service), or
    // null on an order that is not split into courses.
    // again: the line is one already on the order being put back with another
    // quantity, so what was true when it was rung up (the item was on sale,
    // its options were offered) is not asked a second time.
    // price: what was typed for an item whose price is typed at the sale. It
    // is the line's price, and the line is its own: two of the item at two
    // prices are never added together.
    suspend fun addItem(itemId: String, qty: Int, mods: List<ModPick>, note: String?, course: Int? = null, seat: Int? = null, again: Boolean = false, price: Long? = null): Result<Unit> =
        runCatching {
            require(qty > 0) { "bad qty" }
            val t = ensureTicket()
            val (tenant, _, _) = ctx()
            val dao = db.catalog()
            val item = dao.item(itemId) ?: error("unknown item")
            require(item.is_available || again) { "${item.name} is sold out" }
            val taxes = dao.taxesForItem(itemId)
            if (mods.isNotEmpty() && !again) {
                val linked = dao.modifiersForItem(itemId).map { it.id }.toSet()
                mods.forEach { require(linked.contains(it.id)) { "bad modifier" } }
            }
            require(mods.all { it.qty in 1..OptionRules.MOST_OF_ONE }) { "bad modifier" }
            // the same add-ons, and as many of each: a grillade with one
            // sausage and one with three are two lines
            val picked = mods.map { it.id to it.qty }.sortedBy { it.first }
            val lines = db.tickets().lines(t.id).first()
            val match = lines.filter { it.voided_at == null && it.sent_to_kitchen_at == null && it.item_id == itemId && it.variant_id == null && it.price_kind == null && (it.note ?: "") == (note ?: "") && it.course == course && it.seat == seat }
                .firstOrNull { l -> db.tickets().lineMods(l.id).map { it.modifier_id to it.qty }.sortedBy { it.first } == picked }
            if (match != null && price == null) {
                setQty(match.id, match.qty + qty, "quantity change")
                return@runCatching
            }
            val lineId = Uuid7.next()
            // each add-on for every one of the item on the line: two burgers, two eggs
            val onLine = mods.map { it.copy(price = Calc.addonForLine(it.price, qty)) }
            // What this till charges goes with the line (price, name, each
            // modifier's price), so the server stores the sale as issued even if
            // the catalog changed while the tablet was offline.
            val modArr = buildJsonArray {
                onLine.forEach { m ->
                    add(buildJsonObject { put("modifier_id", m.id); put("price", m.price); put("name", m.name); put("qty", m.qty) })
                }
            }
            db.withTransaction {
                db.tickets().upsertLines(listOf(
                    TicketLineEntity(lineId, tenant, t.id, itemId, null, item.name, price ?: item.price, qty, note, course, seat = seat),
                ))
                db.tickets().upsertLineMods(onLine.map { TicketLineModEntity(lineId, it.id, it.name, it.price, it.qty) })
                db.catalog().upsertLineTaxes(taxes.map { TicketLineTaxEntity(lineId, it.id, it.rate_bp, it.type) })
                db.outbox().enqueue(op("ticket.add_line", buildJsonObject {
                    put("id", lineId); put("ticket_id", t.id); put("item_id", itemId)
                    put("qty", qty); note?.let { put("note", it) }; course?.let { put("course", it) }; seat?.let { put("seat", it) }
                    put("unit_price", price ?: item.price); put("name_snapshot", item.name)
                    put("modifiers", modArr)
                }))
            }
            if (t.bill_at != null) setBill(t.id, null)
            pushNow(context)
        }

    suspend fun setQty(lineId: String, qty: Int, reason: String): Result<Unit> = runCatching {
        val lines = currentLines()
        val line = lines.firstOrNull { it.id == lineId } ?: error("bad line")
        val itemId = line.item_id ?: error("bad line")
        // Everything that could refuse the new line is checked before the old
        // one comes off: more of something that has run out is refused here,
        // and fewer of it is always allowed.
        val item = db.catalog().item(itemId) ?: error("unknown item")
        require(qty <= line.qty || item.is_available) { "${item.name} is sold out" }
        // its options as they were rung up, at the prices charged then: for one of the item, held again for the new quantity
        val mods = db.tickets().lineMods(lineId).map { ModPick(it.modifier_id, it.name_snapshot, Calc.addonPerOne(it.price, line.qty), it.qty) }
        voidLine(lineId, reason, settle = qty <= 0).getOrThrow()
        // one whose price was typed keeps the price typed for it
        if (qty > 0) addItem(itemId, qty, mods, line.note, line.course, line.seat, again = true, price = line.unit_price.takeIf { item.open_price }).getOrThrow()
    }

    // Split check: takes `units` off a line and puts them on a new line of the
    // same order, on the check given. Same item, price, note, course, taxes
    // and kitchen state: nothing is voided and nothing goes to the kitchen
    // again. A line with a priced add-on is not divided (the server gives the
    // new line the add-on's whole price); it moves whole.
    suspend fun splitLine(lineId: String, units: Int, toCheck: Int): Result<String> = runCatching {
        val line = db.tickets().line(lineId) ?: error("That line is gone")
        require(!line.paid && line.voided_at == null) { "That line cannot be divided" }
        require(line.qty % 1000 == 0 && units >= 1 && units * 1000 < line.qty) { "Pick fewer than the line has" }
        require(db.tickets().modSum(lineId) == 0L) { "This line has a priced add-on and cannot be divided. Move the whole line instead." }
        val newId = Uuid7.next()
        db.withTransaction {
            db.tickets().setQty(lineId, line.qty - units * 1000)
            db.tickets().upsertLines(listOf(line.copy(id = newId, qty = units * 1000, server_seq = null, check_no = toCheck)))
            db.tickets().upsertLineMods(db.tickets().lineMods(lineId).map { it.copy(line_id = newId) })
            db.catalog().upsertLineTaxes(db.catalog().lineTaxes(lineId).map { it.copy(line_id = newId) })
            db.outbox().enqueue(op("ticket.split_line", buildJsonObject {
                put("line_id", lineId); put("new_id", newId); put("qty", units * 1000)
            }))
            // a kitchen screen holding the line is sent it again as two lines,
            // so a void or a tick on the new one reaches it (Parts.divided)
            line.kds_id?.let { k ->
                val again = db.service().partsOf(k).mapNotNull { com.restopos.core.kitchen.Parts.divided(it, lineId, newId, units) }
                if (again.isNotEmpty()) db.service().upsertParts(again)
            }
        }
        if (line.kds_id != null) screenKick.now()
        pushNow(context)
        newId
    }

    // No reason is asked for: "void" stands in when none is given.
    // settle: close the order if what is left is paid; not while a quantity is
    // changed (setQty takes the line off and puts it back at once)
    suspend fun voidLine(lineId: String, reason: String, approvedBy: String? = null, settle: Boolean = true): Result<Unit> = runCatching {
        val why = reason.ifBlank { "void" }
        val at = java.time.Instant.now().toString()
        val ticketId = db.tickets().line(lineId)?.ticket_id
        db.withTransaction {
            db.tickets().voidLine(lineId, at, why)
            db.outbox().enqueue(op("ticket.void_line", buildJsonObject {
                put("line_id", lineId); put("reason", why)
                approvedBy?.let { put("approved_by", it) }
            }))
        }
        val t = ticketId?.let { db.tickets().openTicket(it) }
        if (t != null && settle) {
            // what is left is paid: the order is done, and lets go of its table
            if (OrderClose.settled(db.tickets().allLines(t.id))) {
                closeSettled(t.id).getOrThrow()
                com.restopos.core.ui.Toaster.say("Everything left on this order is paid, so the order is closed.")
            }
            // the bill printed before no longer says what is owed
            else if (t.bill_at != null) setBill(t.id, null)
        }
        pushNow(context)
    }

    // An order with nothing left to pay is closed as paid (OrderClose): after
    // its last unpaid items were taken off, or from the floor for one left
    // open that way by an older build. The server closes it the same way on
    // ticket.cancel (0125).
    suspend fun closeSettled(ticketId: String): Result<Unit> = runCatching {
        val t = db.tickets().openTicket(ticketId) ?: return@runCatching
        require(OrderClose.settled(db.tickets().allLines(ticketId))) { "Something on this order is still to pay" }
        db.withTransaction {
            db.tickets().setStatus(ticketId, "paid")
            db.service().servedWith(ticketId, System.currentTimeMillis())
            db.outbox().enqueue(op("ticket.cancel", buildJsonObject { put("ticket_id", ticketId) }))
        }
        if (session.activeTicket() == ticketId) session.clearActiveTicket()
        pushNow(context)
    }

    private suspend fun currentLines() =
        db.tickets().lines(activeTicket()?.id ?: error("no ticket")).first()

    // Payment (spec 7.5): one Room txn creates receipt + lines + payments,
    // marks the covered lines paid, bumps the device receipt sequence, and
    // queues the op. coverLineIds defaults to every unpaid line; a split bill
    // names the lines each receipt covers. A receipt settles its lines in
    // full: the server would store a part payment, but flagged for review.
    suspend fun pay(
        payments: List<PayInput>,
        discounts: List<DiscountPick>,
        servicePct: Int = 0,
        coverLineIds: List<String>? = null,
    ): Result<ReceiptEntity> = runCatching {
        // What the server would refuse is refused here, before any money is
        // recorded: a receipt it rejects would leave a payment stranded.
        require(staff.can("payment.take")) { "You are not allowed to take payment" }
        // the customer's points (0128) come off after every other discount, as the server takes them
        @Suppress("NAME_SHADOWING") val discounts = discounts.sortedBy { it.points }
        // a discount needs someone allowed to give it: the person paying, or whoever approved it on the register.
        // Points spent are the customer's, not a discount the shop gives.
        val approver = discounts.firstNotNullOfOrNull { it.approvedBy }
        require(discounts.none { !it.points } || staff.can("sale.apply_discount") || may(approver, "sale.apply_discount")) { "You are not allowed to give a discount" }
        val t = activeTicket() ?: error("no ticket")
        val (tenant, store, deviceId) = ctx()
        val lines = currentLines().filter { it.voided_at == null }
        require(lines.isNotEmpty()) { "empty ticket" }
        val covered = coverLineIds?.toSet() ?: lines.filter { !it.paid }.map { it.id }.toSet()
        val payLines = lines.filter { covered.contains(it.id) && !it.paid }
        require(payLines.isNotEmpty()) { "no lines covered" }
        val calcLines = payLines.map { l ->
            val taxes = db.catalog().lineTaxes(l.id)
            val modSum = db.tickets().modSum(l.id)
            Calc.Line(
                Calc.lineAmount(l.unit_price, l.qty) + modSum,
                taxes.map { Calc.TaxRate(it.rate_bp, it.type) },
            )
        }
        val restricted = HashSet<String>()
        val discPicks = discounts.map { d ->
            if (d.discountId != null) {
                val row = db.catalog().discount(d.discountId) ?: error("bad discount")
                if (row.requires_approval) {
                    // only someone allowed to give it, and they are named on the receipt
                    require((staff.id() != null && staff.can("sale.apply_restricted_discount")) || may(d.approvedBy, "sale.apply_restricted_discount")) { "${row.name} needs a manager" }
                    restricted.add(row.id)
                }
                Calc.Discount(if (row.type == "percent") row.value.toInt() else null, row.value)
            } else {
                Calc.Discount(if (d.type == "percent") d.value.toInt() else null, d.value)
            }
        }
        val totals = Calc.totalsRounded(calcLines, discPicks, servicePct)
        val chunk = payments.sumOf { it.amount }
        require(chunk == totals.total) { "Payment must equal the amount due" }
        // On account (0114): a bill on the sale's customer, by someone allowed to give credit
        val accountType = db.accounts().paymentType()
        val onAccount = accountType?.let { at -> payments.filter { it.paymentTypeId == at.id }.sumOf { it.amount } } ?: 0L
        if (onAccount > 0) {
            require(t.customer_id != null) { "Pick the customer first: a sale on account is put on someone's account" }
            require(staff.can("sale.on_account")) { "You are not allowed to sell on account" }
            require(PosSettings.parse(db.ops().settings()).accounts) { "This shop does not sell on account" }
        }
        val owedAfter = if (onAccount > 0) db.accounts().balance(t.customer_id!!) + onAccount else null
        // the ticket closes when this receipt leaves no unpaid line behind
        val closing = lines.none { !it.paid && !covered.contains(it.id) }

        val device = db.catalog().device(deviceId) ?: error("no device")
        val storeRow = db.catalog().store(store) ?: error("no store")
        val seq = device.last_receipt_seq + 1
        // "Start again each day": the bill is numbered within its day closing,
        // with the closing's number in front so no two bills ever share one.
        val settings = PosSettings.parse(db.ops().settings())
        val daySeq = session.periodSeq() + 1
        val number = if (settings.billReset) {
            val closing = (db.ops().lastDayClose(deviceId)?.number ?: 0) + 1
            "${storeRow.code}-${device.code}-${closing.toString().padStart(4, '0')}-${daySeq.toString().padStart(4, '0')}"
        } else {
            "${storeRow.code}-${device.code}-${seq.toString().padStart(6, '0')}"
        }
        // Loyalty points (0128): what this receipt uses (the Points discount,
        // as charged) and what it earns on what it comes to after it. The
        // tablet's balance moves with the sale; the server keeps these figures.
        val pointsAt = discounts.indexOfFirst { it.points }
        val used = if (pointsAt >= 0) totals.discountAmounts[pointsAt] else 0L
        val customer = t.customer_id?.let { db.customers().customer(it) }
        if (used > 0) {
            require(customer != null) { "Pick the customer first: points are a customer's" }
            require(used <= customer.points) { "${customer.name} has ${LoyaltyRules.say(customer.points.coerceAtLeast(0))} in points" }
        }
        val earned = if (settings.loyalty && customer != null) LoyaltyRules.earned(totals.total, settings.loyaltyBp) else 0L
        val pointsAfter = if (customer != null && (settings.loyalty || used > 0)) customer.points + earned - used else null
        val pointsMoved = customer != null && (earned > 0 || used > 0)
        val receiptId = Uuid7.next()
        val now = System.currentTimeMillis()
        val types = db.ops().allPaymentTypes().associateBy { it.id }
        // what the receipt prints, kept with it so a reprint is the same paper
        val doc = docs.encode(docs.receipt(
            "receipt", t, payLines, totals,
            discounts.mapIndexed { i, d -> com.restopos.core.print.DocAmount(d.name, totals.discountAmounts[i]) }.filter { it.amount > 0 },
            payments.map { com.restopos.core.print.DocPayment(it.label ?: types[it.paymentTypeId]?.name ?: "Paid", it.amount, it.tendered, it.change, it.reference) },
            number, now,
        ).copy(owed = owedAfter, pointsEarned = earned.takeIf { it > 0 }, pointsBalance = pointsAfter))
        val payArr = buildJsonArray {
            payments.forEach { p ->
                add(buildJsonObject {
                    put("payment_type_id", p.paymentTypeId); put("amount", p.amount)
                    p.tendered?.let { put("tendered", it) }; put("change", p.change)
                    p.reference?.let { put("reference", it) }
                })
            }
        }
        val discArr = buildJsonArray {
            discounts.forEachIndexed { i, d ->
                add(buildJsonObject {
                    d.discountId?.let { put("discount_id", it) }
                    put("type", d.type); put("value", d.value); put("name", d.name)
                    put("amount", totals.discountAmounts[i]) // as charged
                    if (d.points) put("points", true)
                    if (restricted.contains(d.discountId)) {
                        (d.approvedBy?.takeIf { !staff.can("sale.apply_restricted_discount") } ?: staff.id())?.let { put("approved_by", it) }
                    }
                })
            }
        }
        val lineArr = buildJsonArray { payLines.forEach { add(it.id) } }
        // A Premium MRA client's sale is made into its invoice here, before
        // anything is written: its counter, number and hash fixed now, the
        // invoice never built again. What the MRA cannot take stops the payment.
        val invoice = mra.sale(
            settings, device, storeRow, receiptId, number, now, payLines.map { it.id }, totals,
            payments.map { (types[it.paymentTypeId]?.kind ?: "other") to it.amount }, staff.current.value?.employee?.name,
        )
        if (invoice is com.restopos.core.mra.MraIssuer.Refused) error(invoice.why)
        val issued = invoice as? com.restopos.core.mra.MraIssuer.Ready
        // a tablet that is setting up writes down what the sale takes off the shelf, for Go live
        val trial = db.tryingOut(session)
        db.withTransaction {
            db.receipts().insertReceipt(
                ReceiptEntity(receiptId, tenant, store, deviceId, t.id, number,
                    subtotal = totals.subtotal, discount_total = totals.discount,
                    tax_total = totals.tax, service_charge = totals.service, rounding = totals.rounding, total = totals.total,
                    device_time = now, doc = doc,
                    customer_id = if (pointsMoved) customer?.id else null, points_earned = earned, points_used = used),
            )
            if (customer != null && earned != used) db.customers().addPoints(customer.id, earned - used)
            db.receipts().insertLines(payLines.map {
                ReceiptLineEntity(Uuid7.next(), tenant, receiptId, it.name_snapshot, it.unit_price, it.qty, it.id, it.list_price, it.price_kind, it.price_label)
            })
            db.receipts().insertPayments(payments.map {
                ReceiptPaymentEntity(Uuid7.next(), tenant, receiptId, it.paymentTypeId, it.amount, it.tendered, it.change, it.reference)
            })
            // a credit note spent (0109): what this sale took comes off the note
            // here; the server's figure comes back with the next pull
            db.notes().paymentType()?.let { noteType ->
                payments.filter { it.paymentTypeId == noteType.id && it.reference != null }.forEach { p ->
                    db.notes().byNumber(p.reference!!)?.let { n ->
                        val left = (n.balance - p.amount).coerceAtLeast(0)
                        db.notes().setBalance(n.id, left, if (left == 0L) "used" else n.status)
                    }
                }
            }
            // A collection (0113): each line handed over from a deposit takes
            // what the deposit still holds of it, and that part moves no stock
            // (it left the shelf the day the deposit was taken). The Deposit
            // payment comes off what is free on the deposit. The server does
            // the same when the bill arrives, and its figures come back.
            val held = HashMap<String, Int>()
            val touched = LinkedHashSet<String>()
            payLines.forEach { l ->
                val dl = l.deposit_line_id?.let { db.deposits().line(it) } ?: return@forEach
                val d = db.deposits().deposit(dl.deposit_id) ?: return@forEach
                val h = if (d.status == "open") minOf(l.qty, dl.left) else 0
                if (h > 0) { db.deposits().collected(dl.id, h); held[l.id] = h }
                touched += d.id
            }
            db.deposits().paymentType()?.let { dt ->
                payments.filter { it.paymentTypeId == dt.id && it.reference != null }.forEach { p ->
                    db.deposits().byNumber(p.reference!!)?.let { d ->
                        db.deposits().upsert(listOf(d.copy(used = d.used + minOf(p.amount, d.free.coerceAtLeast(0)))))
                        touched += d.id
                    }
                }
            }
            touched.forEach { did ->
                val d = db.deposits().deposit(did) ?: return@forEach
                if (d.status == "open" && db.deposits().lines(did).all { it.left == 0 }) db.deposits().upsert(listOf(d.copy(status = "collected")))
            }
            // a sale paid in part or whole on account (0114): a bill on its customer, under the receipt's own id
            if (onAccount > 0) db.accounts().upsertBills(listOf(com.restopos.core.database.AccountBillEntity(
                receiptId, tenant, store, deviceId, t.customer_id, number, java.time.LocalDate.now().toString(), onAccount, created_at = now,
            )))
            db.tickets().markPaid(payLines.map { it.id })
            // what was sold leaves this till's copy of the shelf at once; the server's figure comes back with the next sync
            db.moveStock(store, payLines.mapNotNull { l -> (l.qty - (held[l.id] ?: 0)).takeIf { it > 0 }?.let { l to -it } }, noted = if (trial) "sale" else null)
            if (closing) db.tickets().setStatus(t.id, "paid")
            if (closing) db.service().servedWith(t.id, System.currentTimeMillis())
            // the till with its MRA counter and chain moved on, when the sale went to the MRA
            db.catalog().upsertDevices(listOf((issued?.device ?: device).copy(last_receipt_seq = seq)))
            issued?.let { db.mra().insert(it.entity) }
            db.outbox().enqueue(op("receipt.create", buildJsonObject {
                put("id", receiptId); put("ticket_id", t.id); put("store_id", store)
                put("device_id", deviceId); put("number", number); put("device_seq", seq)
                // when it was sold, by this till's clock; without it the server
                // would date an offline sale by when it arrived
                put("device_time", java.time.Instant.ofEpochMilli(now).toString())
                // the server derives the charge from the percentage; it refuses an amount
                if (servicePct > 0) put("service_pct", servicePct)
                if (totals.rounding != 0L) put("rounding", totals.rounding)
                put("payments", payArr); put("discounts", discArr); put("line_ids", lineArr)
                if (discounts.isNotEmpty() && !staff.can("sale.apply_discount")) approver?.let { put("approved_by", it) }
                if (pointsMoved) put("points", buildJsonObject { put("customer_id", customer!!.id); put("earned", earned) })
            }))
            // after its receipt: the server compares the two (0132)
            issued?.let { db.outbox().enqueue(op("mra.record", com.restopos.core.mra.MraIssue.record(it.entity))) }
        }
        session.setPeriodSeq(daySeq)
        if (closing) session.clearActiveTicket()
        pushNow(context)
        ReceiptEntity(receiptId, tenant, store, deviceId, t.id, number,
            subtotal = totals.subtotal, discount_total = totals.discount,
            tax_total = totals.tax, service_charge = totals.service, rounding = totals.rounding, total = totals.total,
            device_time = now, doc = doc,
            customer_id = if (pointsMoved) customer?.id else null, points_earned = earned, points_used = used)
    }
}
