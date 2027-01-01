package com.restopos.core.data

import com.restopos.core.database.owed
import android.content.Context
import androidx.room.withTransaction
import com.restopos.core.common.Uuid7
import com.restopos.core.database.CreditNoteEntity
import com.restopos.core.database.OutboxEntity
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptLineEntity
import com.restopos.core.database.ReceiptPaymentEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.database.TillLogEntity
import com.restopos.core.print.DocPayment
import com.restopos.core.print.Docs
import com.restopos.core.print.EscPos
import com.restopos.core.print.PrintError
import com.restopos.core.print.Printing
import com.restopos.core.print.ReceiptDoc
import com.restopos.core.sync.SessionStore
import com.restopos.core.sync.pushNow
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import javax.inject.Inject
import javax.inject.Singleton

// What Save did: how many lines went to the kitchen, and what a printer said
// if it could not print. `nowhere` says which lines no printer took, for a
// restaurant with no kitchen display to have them on; `onDisplay` is whether
// it has one (the display is the premium tier's).
data class SaveResult(val sent: Int, val errors: List<String>, val nowhere: String? = null, val onDisplay: Boolean = true) {
    // What the till says when a send did not go wholly as it should; null
    // when it did. `where` is how the order is named; `again` adds where the
    // paper can be printed again.
    fun trouble(where: String = "The order", again: Boolean = true): String? {
        if (errors.isEmpty() && nowhere == null) return null
        val failed = errors.isNotEmpty()
        return listOfNotNull(
            errors.firstOrNull(),
            if (failed && onDisplay) "$where is on the kitchen display." else null,
            if (failed && again) "Print it again from More once the printer answers." else null,
            nowhere,
        ).joinToString(" ")
    }
}

// A line of a receipt, for the refund sheet: how many it sold and how many of
// them have been given back already. Quantities in thousandths.
data class RefundLine(val id: String, val name: String, val qty: Int, val done: Int, val itemId: String? = null, val variantId: String? = null) {
    val left: Int get() = qty - done
    // sold by weight or volume: it comes back whole or not at all
    val whole: Boolean get() = qty % 1000 == 0 && done % 1000 == 0
}

// What a waiter and a cashier do to an order besides adding items and taking
// payment: send it to the kitchen, print the bill, take an item off, hand the
// order to another waiter, refund a receipt, correct how a bill was paid.
// Like every write on the till: the row and its outbox op in one transaction.
@Singleton
class OrderOps @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val staff: StaffSession,
    // what takes an order or moves money waits for the day and a clocked-in person (SellGate)
    private val sell: SellCheck,
    private val tickets: TicketRepository,
    private val docs: DocBuilder,
    private val printing: Printing,
    private val kitchen: Kitchen,
    private val service: ServiceRepository,
    private val screens: com.restopos.core.kitchen.ScreenLink,
    private val mra: com.restopos.core.mra.MraIssuer,
    private val mraSender: com.restopos.core.mra.MraSender,
    @ApplicationContext private val context: Context,
) {
    // What a receipt says of the MRA as it prints now: its QR code, or Not Yet
    // Fiscalised; nothing for one that never went to the MRA.
    private suspend fun fiscalOf(receiptId: String) = com.restopos.core.mra.MraQrPng.fiscal(db.mra().byReceipt(receiptId))

    // A Premium MRA client's paper waits for the MRA, about 10 seconds at most
    // (the guide's 9.1), so that it prints with its QR code.
    private suspend fun waitForMra(receiptId: String) {
        val e = db.mra().byReceipt(receiptId) ?: return
        if (e.status == "waiting" || e.status == "unsure") runCatching { mraSender.sendNow() }
    }

    // one that takes an order or moves money waits for the gate (SellCheck)
    // `gated` false: what follows a payment already made (the kitchen's share of it)
    private suspend fun op(type: String, payload: JsonObject, gated: Boolean = true): OutboxEntity {
        if (gated) sell.check(type)
        return OutboxEntity(Uuid7.next(), type, payload.toString(), employee_id = staff.id())
    }

    // Send: what the kitchen has not had yet goes onto the kitchen display as
    // one ticket and is printed where its category prints, then marked as
    // sent. Sending again sends only what was added since. A printer that
    // does not answer does not hold the order back: it is on the display, the
    // till says which printer failed, and the paper can be printed again.
    // One send at a time: a send reads what the kitchen has not had, prints it
    // and only then marks it sent, so a second tap while the first was still
    // printing sent the same food again (two papers, two kitchen cards). The
    // second now waits, and finds nothing left to send.
    private val sending = Mutex()

    // Asked before anything prints: a kitchen ticket printed and then refused would reach the kitchen all the same (SellGate).
    suspend fun save(): Result<SaveResult> = runCatching { sell.check("ticket.send"); sending.withLock { saveNow() } }

    private suspend fun saveNow(): SaveResult = run {
        val t = tickets.activeTicket() ?: return@run SaveResult(0, emptyList())
        // a shop has no kitchen: nothing is ever sent to one
        val settings = PosSettings.parse(db.ops().settings())
        if (settings.retail) return@run SaveResult(0, emptyList())
        val display = settings.premium
        // an order type set to never go to the kitchen is only put away
        val mode = (t.dining_option_id?.let { db.ops().dining(it) } ?: db.catalog().diningOptions().firstOrNull { it.is_default })?.kitchen ?: "save"
        if (mode == "off") return@run SaveResult(0, emptyList(), onDisplay = display)
        val fresh = db.tickets().lines(t.id).first().filter { it.sent_to_kitchen_at == null && !it.paid }
        if (fresh.isEmpty()) return@run SaveResult(0, emptyList(), onDisplay = display)
        val out = docs.kitchen(t, fresh, "ORDER")
        markSent(t.id, out.printed)
        SaveResult(out.printed.size, out.errors, unseen(out), display)
    }

    // A line no printer took and no kitchen screen shows reached nobody in the
    // kitchen, on any plan: the till says which. (The till's own Kitchen tab
    // has it, but the kitchen does not look there.)
    private fun unseen(out: KitchenOutcome): String? = Routing.nowhereText(out.nowhere, out.screens)

    private suspend fun markSent(ticketId: String, ids: List<String>, gated: Boolean = true) {
        if (ids.isEmpty()) return
        val now = Instant.now().toString()
        // the same lines as one ticket on the kitchen display
        val onScreen = kitchen.prepare(ticketId)
        db.withTransaction {
            db.tickets().markSent(ids, now)
            kitchen.put(onScreen, ids)
            // and each kitchen screen's part of them, written down with the
            // send itself: the till then keeps at it until each screen has it
            screens.write(onScreen, ids)
            db.outbox().enqueue(op("ticket.send", buildJsonObject {
                put("ticket_id", ticketId); put("sent_at", now)
                put("line_ids", buildJsonArray { ids.forEach { add(it) } })
            }, gated))
        }
        screens.kick()
        kitchen.afterSend(ticketId)
        pushNow(context)
    }

    // An order type that goes to the kitchen when it is paid (take away): the
    // lines of this payment that the kitchen has not had yet.
    suspend fun sendOnPay(ticketId: String, lineIds: List<String>) = sending.withLock { sendOnPayNow(ticketId, lineIds) }

    private suspend fun sendOnPayNow(ticketId: String, lineIds: List<String>) {
        val t = db.tickets().ticket(ticketId) ?: return
        // a shop has no kitchen: a sale that is paid is finished
        val settings = PosSettings.parse(db.ops().settings())
        if (settings.retail) return
        val mode = (t.dining_option_id?.let { db.ops().dining(it) } ?: db.catalog().diningOptions().firstOrNull { it.is_default })?.kitchen ?: "save"
        if (mode == "off") return
        // "save" too: a bill paid without ever pressing Save must still reach the kitchen
        val fresh = db.tickets().allLines(ticketId).filter { lineIds.contains(it.id) && it.sent_to_kitchen_at == null && it.voided_at == null }
        if (fresh.isEmpty()) return
        val out = docs.kitchen(t, fresh, "ORDER")
        // paid already: the kitchen's share goes whatever the gate says now
        markSent(ticketId, out.printed, gated = false)
        (out.errors + listOfNotNull(unseen(out))).forEach { printing.report(it) }
    }

    // After a payment: the receipt prints, the drawer opens if the payment
    // type opens it, and anything paid that the kitchen never had is sent.
    // None of it holds the till up: it runs behind, and a printer that does
    // not answer is reported on the screen.
    // perGuest: the bill was split evenly between guests, and each of them
    // gets a copy of the receipt that says their share and the tax in it. It
    // is still one receipt, with one number.
    // print: false when the cashier is being asked whether this payment gets a
    // receipt (afterAsk): all but the paper happens at once.
    // masterOf: the order, when this was the last of several payments on it.
    fun afterPay(r: ReceiptEntity, perGuest: Boolean = false, openDrawer: Boolean = false, print: Boolean = true, masterOf: String? = null) {
        printing.scope.launch {
            runCatching { paid(r, perGuest, openDrawer, print) }
            if (masterOf != null) parts.withLock { master(masterOf) }
        }
    }

    // Whether there is a printer for receipts: with none, the question about paper says so.
    suspend fun canPrint(): Boolean = printing.receiptPrinter() != null

    // One at a time and in the order asked for, so that the master receipt
    // comes out after the parts it adds up, also when one waits for the MRA.
    private val parts = Mutex()

    // The cashier answered: yes prints the receipt just issued, and masterOf (the
    // last part of a split check) is followed by the master receipt either way.
    // shares: a bill paid in several payments on one receipt (Equally, By
    // amount): yes prints a copy for each payment, and the receipt itself, with
    // all of them on it, comes last either way: it is that bill's master.
    fun afterAsk(receiptId: String, yes: Boolean, masterOf: String?, shares: Boolean = false) {
        printing.scope.launch {
            parts.withLock {
                // yes with no printer says why nothing comes out, once
                if (!canPrint()) {
                    if (yes) printCopy(receiptId).onFailure { printing.report(it.message ?: "The receipt did not print") }
                    return@withLock
                }
                val whole = shares && masterOf == null
                if (yes || whole) {
                    runCatching { waitForMra(receiptId) }
                    val r = if (shares && yes) db.ops().receipt(receiptId) else null
                    if (r != null) printShares(docFor(r).copy(fiscal = fiscalOf(r.id)), false)
                    if (whole || !shares) printCopy(receiptId).onFailure { printing.report(it.message ?: "The receipt did not print") }
                }
                if (masterOf != null) master(masterOf)
            }
        }
    }

    // A copy of the receipt for each of its payments, saying which share it is.
    private suspend fun printShares(doc: ReceiptDoc, drawer: Boolean) = doc.payments.forEachIndexed { i, pay ->
        docs.print(doc.copy(payments = listOf(pay), share = i + 1, shares = doc.payments.size), drawer && i == 0)
            .onFailure { printing.report(it.message ?: "The receipt did not print") }
    }

    private suspend fun master(ticketId: String) {
        if (canPrint()) printMaster(ticketId).onFailure { printing.report(it.message ?: "The master receipt did not print") }
    }

    // Every item and every payment of an order paid in parts, on one paper
    // (MasterReceipt). Nothing is recorded and nothing goes to the MRA.
    suspend fun printMaster(ticketId: String): Result<Unit> = runCatching { docs.print(masterOf(ticketId)).getOrThrow() }

    suspend fun masterText(ticketId: String): String? = runCatching { textOf(masterOf(ticketId)) }.getOrNull()

    private suspend fun masterOf(ticketId: String): ReceiptDoc {
        val bills = db.receipts().billsOf(ticketId).mapNotNull { db.ops().receipt(it) }
        require(bills.size >= 2) { "This order was not paid in parts" }
        // a part paid on another till that has not reached this one: a master without it would be wrong
        val onBills = bills.flatMap { db.receipts().lines(it.id) }.map { it.ticket_line_id }
        val missing = null !in onBills && db.tickets().allLines(ticketId).any { it.paid && it.voided_at == null && it.id !in onBills }
        require(!missing) { "The master receipt did not print: a part of this order was paid on another till and has not reached this one yet." }
        val back = bills.sumOf { db.ops().refundedOf(it.id) }
        val doc = com.restopos.core.print.MasterReceipt.of(bills.map { docFor(it) })
        return doc.copy(refunded = back, refundedAll = back > 0 && back >= doc.total)
    }

    // An exchange is paid: the slip of what came back, then the receipt of what
    // the customer takes. The drawer opens when money went back out of it.
    fun afterExchange(refund: ReceiptEntity, sale: ReceiptEntity) {
        printing.scope.launch {
            runCatching {
                val types = db.ops().allPaymentTypes().associateBy { it.id }
                val drawer = db.receipts().payments(refund.id).any { types[it.payment_type_id]?.opens_drawer == true }
                val slip = docs.decode(refund.doc)
                // the credit note goes to the MRA before its new sale, as it was issued
                waitForMra(refund.id)
                if (slip != null && printing.receiptPrinter() != null) {
                    docs.print(slip.copy(fiscal = fiscalOf(refund.id)), drawer).onFailure { printing.report(it.message ?: "The refund slip did not print") }
                }
                paid(sale, false)
                // the credit note, after the receipt: the customer leaves with both
                db.notes().ofRefund(refund.id)?.let { n -> printNote(n, refund) }
            }
        }
    }

    // The credit note's slip, from the note and the refund that issued it;
    // also what "Print the slip again" prints.
    suspend fun printNote(n: CreditNoteEntity, refund: ReceiptEntity? = null) {
        if (printing.receiptPrinter() == null) return
        val rf = refund ?: db.ops().receipt(n.refund_id)
        val orig = rf?.refund_of?.let { db.ops().receipt(it) }
        val customer = n.customer_id?.let { db.customers().customer(it)?.name }
        val doc = com.restopos.core.print.CreditNoteDoc(n.number, n.amount, n.valid_to, customer, orig?.number ?: rf?.number ?: "", n.created_at, n.issued_by?.let { db.staff().employee(it)?.name })
        docs.printNote(doc).onFailure { printing.report(it.message ?: "The credit note did not print") }
    }

    // the receipt is printed (a copy for each guest of a bill split equally), and the drawer opens if it should
    private suspend fun paid(r: ReceiptEntity, perGuest: Boolean, openDrawer: Boolean = false, print: Boolean = true) {
        val types = db.ops().allPaymentTypes().associateBy { it.id }
        val drawer = openDrawer || db.receipts().payments(r.id).any { types[it.payment_type_id]?.opens_drawer == true }
        // no paper to open it with: the change is given now, whatever is answered about the receipt
        if (!print && drawer) printing.receiptPrinter()?.let { p ->
            printing.send(p, EscPos(EscPos.columnsFor(p.paper_mm)).drawer().bytes(), "Open cash drawer", again = null)
                .onFailure { printing.report(it.message ?: "The drawer did not open") }
        }
        waitForMra(r.id)
        val doc = docs.decode(r.doc ?: db.ops().receipt(r.id)?.doc)?.copy(fiscal = fiscalOf(r.id))
        if (print && doc != null && printing.receiptPrinter() != null) {
            if (perGuest && doc.payments.size >= 2) {
                printShares(doc, drawer)
            } else {
                docs.print(doc, drawer).onFailure { printing.report(it.message ?: "The receipt did not print") }
            }
        }
        val unsent = db.tickets().allLines(r.ticket_id).filter { it.paid && it.sent_to_kitchen_at == null && it.voided_at == null }.map { it.id }
        if (unsent.isNotEmpty()) sendOnPay(r.ticket_id, unsent)
    }

    // The same kitchen tickets again, for an order whose paper was lost.
    suspend fun reprintKitchen(approver: StaffMember? = null): Result<Unit> = runCatching {
        staff.allow("receipts.reprint", "reprint", approver)
        val t = tickets.activeTicket() ?: error("No order is open")
        val sent = db.tickets().lines(t.id).first().filter { it.sent_to_kitchen_at != null }
        require(sent.isNotEmpty()) { "Nothing on this order has been sent to the kitchen yet" }
        val out = docs.kitchen(t, sent, "REPRINT")
        if (out.errors.isNotEmpty()) throw PrintError(out.errors.first())
    }

    // The bill, as many times as it is asked for. Nothing is recorded: it is
    // the order as it stands.
    // The table is marked as waiting to pay whether or not the paper came out:
    // the guests asked for the bill either way.
    suspend fun printBill(discount: DiscountPick?): Result<Unit> = runCatching {
        val t = tickets.activeTicket() ?: error("No order is open")
        val unpaid = db.tickets().lines(t.id).first().filter { !it.paid }
        require(unpaid.isNotEmpty()) { "Nothing to pay on this order" }
        if (t.table_id != null) tickets.setBill(t.id, System.currentTimeMillis())
        docs.print(docs.bill(t, unpaid, discount, service.servicePct(t))).getOrThrow()
    }

    // The bill of one check of a split check.
    suspend fun printCheck(lineIds: List<String>, check: Int, discount: DiscountPick?): Result<Unit> = runCatching {
        val t = tickets.activeTicket() ?: error("No order is open")
        val rows = db.tickets().lines(t.id).first().filter { !it.paid && lineIds.contains(it.id) }
        require(rows.isNotEmpty()) { "Nothing on this check" }
        val bill = docs.bill(t, rows, discount, service.servicePct(t))
        docs.print(bill.copy(order = "${bill.order} - Check $check")).getOrThrow()
    }

    // Taking an item off. Before it is sent it is simply deleted; after, it is
    // a void: the kitchen gets a VOID ticket so they stop making it. Neither
    // asks for a reason.
    suspend fun remove(lineId: String, approver: StaffMember? = null): Result<Unit> = runCatching {
        val line = db.tickets().line(lineId) ?: error("That line is gone")
        val sent = line.sent_to_kitchen_at != null
        val permission = if (sent) "sale.void_sent_line" else "sale.void_line"
        staff.allow(permission, if (sent) "void an item the kitchen already has" else "take an item off an order", approver)
        tickets.voidLine(lineId, if (sent) "void" else "deleted", staff.approvedBy(permission, approver)).getOrThrow()
        if (sent) {
            // a kitchen screen that has the line shows it struck through
            kitchen.voided(line)
            db.tickets().ticket(line.ticket_id)?.let { t -> docs.kitchen(t, listOf(line), "VOID").errors.forEach { printing.report(it) } }
        }
    }

    suspend fun setWaiter(employeeId: String, approver: StaffMember? = null): Result<Unit> = runCatching {
        staff.allow("ticket.reassign", "change the waiter", approver)
        tickets.setWaiter(employeeId, staff.approvedBy("ticket.reassign", approver)).getOrThrow()
    }

    // ---- receipts already issued ----

    suspend fun reprint(receiptId: String, approver: StaffMember? = null): Result<Unit> = runCatching {
        staff.allow("receipts.reprint", "print a receipt again", approver)
        val r = db.ops().receipt(receiptId) ?: error("That receipt is not on this tablet")
        // with its QR code, when the MRA answered since it was first printed
        docs.print(marked(r, docFor(r), reprint = true).copy(fiscal = fiscalOf(r.id))).getOrThrow()
    }

    // What a receipt says about itself when it is printed again or looked at
    // later: that the paper is a copy, and how much of the sale has been
    // refunded since. A copy that reads like the first paper is what someone
    // would bring to the counter to be refunded a second time.
    suspend fun marked(r: ReceiptEntity, doc: ReceiptDoc, reprint: Boolean): ReceiptDoc {
        val back = if (r.type == "sale") db.ops().refundedOf(r.id) else 0L
        // what was owed on account the day of the sale (0114) is not what is owed now: a copy leaves it out
        return doc.copy(reprint = reprint, refunded = back, refundedAll = back > 0 && back >= r.total, owed = if (reprint || back > 0) null else doc.owed,
            // nor is the points balance of that day the balance now (0128)
            pointsBalance = if (reprint || back > 0) null else doc.pointsBalance)
    }

    // Another copy of a receipt that has just been issued, for the guest who
    // asks for one. Unlike a reprint from the receipt list it needs no
    // permission: it is the same sale, still on the screen.
    suspend fun printCopy(receiptId: String): Result<Unit> = runCatching {
        val r = db.ops().receipt(receiptId) ?: error("That receipt is not on this tablet")
        docs.print(docFor(r).copy(fiscal = fiscalOf(r.id))).getOrThrow()
    }

    // What of a sale can go on a gift receipt, and until when. lines: null for a
    // sale that can only come back whole. leftOut: what was sold at a discount,
    // in a shop that gives no gift receipt for that.
    data class Giftable(val until: java.time.LocalDate, val lines: List<RefundLine>?, val leftOut: List<String> = emptyList(), val none: Boolean = false)

    suspend fun giftable(receiptId: String): Giftable? {
        val r = db.ops().receipt(receiptId)?.takeIf { it.type == "sale" } ?: return null
        val settings = PosSettings.parse(db.ops().settings())
        val until = GiftReceipts.until(r.device_time, settings) ?: return null
        val lines = refundable(receiptId)
        if (settings.giftDiscounted) return Giftable(until, lines, none = lines?.none { it.left > 0 } ?: (db.ops().refundCount(receiptId) > 0))
        val sold = db.receipts().lines(receiptId)
        val cheap = sold.filter { l ->
            GiftReceipts.discounted(r, l) || l.ticket_line_id?.let { db.tickets().line(it) }?.item_id
                ?.let { item -> db.gifts().promoted(item, db.tickets().line(l.ticket_line_id)?.variant_id ?: "", r.device_time, l.unit_price) > 0 } == true
        }
        // a sale that comes back whole or not at all goes on one whole or not at all
        if (lines == null) return Giftable(until, null, cheap.map { it.name_snapshot }, none = cheap.isNotEmpty() || db.ops().refundCount(receiptId) > 0)
        val out = cheap.mapNotNull { it.ticket_line_id }.toSet()
        val on = lines.filter { it.id !in out }
        return Giftable(until, on, lines.filter { it.id in out && it.left > 0 }.map { it.name }, none = on.none { it.left > 0 })
    }

    // The sale without its prices, for whoever is given the goods to exchange
    // them with (GiftReceipts). picks: what is on it, order line id to quantity;
    // null: all that can be. Each one printed is kept, under its own number,
    // once it is on paper: one that did not print is no gift receipt.
    suspend fun printGift(receiptId: String, picks: Map<String, Int>?): Result<Unit> = runCatching {
        val r = db.ops().receipt(receiptId) ?: error("That receipt is not on this tablet")
        require(r.type == "sale") { "A refund has no gift receipt" }
        val settings = PosSettings.parse(db.ops().settings())
        require(settings.retail && settings.giftReceipts) { "Gift receipts are switched off. Switch them on in the back office, under Gift receipts." }
        val can = giftable(receiptId) ?: error("The last exchange date of this receipt has passed")
        require(!can.none) { if (can.leftOut.isEmpty()) "Everything on this receipt has already come back" else "This shop gives no gift receipt for goods sold at a discount" }
        val goods = if (can.lines == null) db.receipts().lines(receiptId).map { GiftReceipts.Line(it.ticket_line_id ?: "", it.name_snapshot, it.qty) }
        else can.lines.mapNotNull { l -> (if (picks == null) l.left else (picks[l.id] ?: 0).coerceAtMost(l.left)).takeIf { it > 0 }?.let { GiftReceipts.Line(l.id, l.name, it) } }
        require(goods.isNotEmpty()) { "Pick what is on the gift receipt" }
        val tenant = session.tenantId() ?: error("no tenant")
        val store = session.storeId() ?: error("no store")
        val device = session.deviceId() ?: error("no device")
        val now = System.currentTimeMillis()
        val slip = com.restopos.core.database.GiftReceiptEntity(
            Uuid7.next(), tenant, store, device, GiftReceipts.newCode(), r.id, can.until.toString(), GiftReceipts.write(goods), printed_by = staff.id(), printed_at = now,
        )
        docs.printGift(com.restopos.core.print.GiftDoc(r.number, slip.code, r.device_time, can.until, goods.map { com.restopos.core.print.GiftLine(it.qty, it.name) }, settings.giftNote)).getOrThrow()
        db.withTransaction {
            db.gifts().upsert(listOf(slip))
            db.outbox().enqueue(op("gift.print", buildJsonObject {
                put("id", slip.id); put("code", slip.code); put("receipt_id", r.id); put("store_id", store); put("device_id", device)
                put("valid_to", slip.valid_to); put("printed_at", Instant.ofEpochMilli(now).toString())
                if (can.lines != null) put("lines", buildJsonArray {
                    goods.forEach { l -> add(buildJsonObject { put("ticket_line_id", l.id); put("qty", l.qty) }) }
                })
            }))
        }
        pushNow(context)
    }

    // The receipt as plain text, to send by e-mail or message.
    suspend fun receiptText(receiptId: String): String? {
        val r = db.ops().receipt(receiptId) ?: return null
        return textOf(docFor(r))
    }

    private suspend fun textOf(d: ReceiptDoc): String {
        val shop = printing.shop()
        val out = ArrayList<String>()
        out += shop.name
        if (shop.address.isNotBlank()) out += shop.address
        if (shop.vat.isNotBlank()) out += "VAT " + shop.vat
        out += (d.parts?.let { "Summary of $it receipts" } ?: ("Receipt " + d.number)) + " · " + java.text.SimpleDateFormat("d MMM yyyy HH:mm", java.util.Locale.UK).format(java.util.Date(d.time))
        out += ""
        d.lines.forEach { l ->
            out += "" + (l.qty + 500) / 1000 + " x " + l.name + "  " + docs.money(l.amount)
            if (l.mods.isNotEmpty()) out += "   + " + l.mods.joinToString(", ")
        }
        out += ""
        d.discounts.forEach { out += "Discount " + it.name + "  -" + docs.money(it.amount) }
        if (d.service != 0L) out += "Service charge  " + docs.money(d.service)
        d.taxes.forEach { t -> out += t.name + (if (t.included) " (included)  " else "  ") + docs.money(t.amount) }
        out += "TOTAL  " + docs.money(d.total)
        d.payments.forEach { pay -> out += pay.name + "  " + docs.money(pay.amount) }
        if (shop.footer.isNotBlank()) { out += ""; out += shop.footer }
        return out.joinToString("\n")
    }

    // A receipt issued before this version has no stored print: it is put
    // together from what the tablet kept (no add-ons, no tax lines).
    // Also a receipt that came from the server (another till's): what it
    // charged is all there, line by line; what it took off the bill is one
    // figure, and its tax one figure.
    suspend fun docOf(r: ReceiptEntity): ReceiptDoc = docFor(r)

    private suspend fun docFor(r: ReceiptEntity): ReceiptDoc {
        docs.decode(r.doc)?.let { return it }
        val types = db.ops().allPaymentTypes().associateBy { it.id }
        // tax that went on top of the prices is in the total; tax inside them is not
        val onTop = r.total - (r.subtotal - r.discount_total + r.service_charge + r.rounding)
        return ReceiptDoc(
            discounts = if (r.discount_total != 0L) listOf(com.restopos.core.print.DocAmount("Discount", r.discount_total)) else emptyList(),
            taxes = if (r.tax_total != 0L) listOf(com.restopos.core.print.DocTax("Tax", 0, r.tax_total, onTop == 0L)) else emptyList(),
            service = r.service_charge,
            kind = if (r.type == "refund") "refund" else "receipt", number = r.number, time = r.device_time,
            lines = db.receipts().lines(r.id).map {
                com.restopos.core.print.DocLine(it.qty, it.name_snapshot, Calc.lineAmount(it.unit_price, it.qty), was = it.list_price?.let { p -> Calc.lineAmount(p, it.qty) }, priceNote = it.price_label)
            },
            subtotal = r.subtotal, rounding = r.rounding, total = r.total,
            payments = db.receipts().payments(r.id).map { DocPayment(types[it.payment_type_id]?.name ?: "Paid", it.amount, it.tendered, it.change, it.reference) },
        )
    }

    // What a receipt charged, line by line, in the form the refund arithmetic
    // takes. Null for a receipt issued before the till kept which line of the
    // order each of its lines paid for: that one can only be refunded whole.
    private suspend fun shares(orig: ReceiptEntity): List<RefundCalc.Share>? {
        val rows = db.receipts().lines(orig.id)
        if (rows.isEmpty() || rows.any { it.ticket_line_id == null }) return null
        val lines = rows.map { l ->
            val id = l.ticket_line_id!!
            // A receipt made here has its order's lines on this tablet, with
            // their add-ons and taxes. One that came from the server (another
            // till's) has only its own lines, and the same two things for each.
            if (orig.pulled) RefundCalc.Line(id, Calc.lineAmount(l.unit_price, l.qty) + db.receipts().modsOf(l.id), l.qty, db.receipts().taxesOf(l.id).map { Calc.TaxRate(it.rate_bp, it.type) })
            else RefundCalc.Line(id, Calc.lineAmount(l.unit_price, l.qty) + db.tickets().modSum(id), l.qty, db.catalog().lineTaxes(id).map { Calc.TaxRate(it.rate_bp, it.type) })
        }
        return RefundCalc.shares(lines, RefundCalc.Receipt(orig.subtotal, orig.discount_total, orig.service_charge, orig.rounding, orig.tax_total, orig.total))
    }

    // The taxes on one line of a receipt, wherever this tablet has them.
    private class TaxRow(val tax_id: String, val rate_bp: Int, val type: String)
    private suspend fun taxRows(orig: ReceiptEntity, ticketLine: String): List<TaxRow> =
        if (orig.pulled) db.receipts().lines(orig.id).firstOrNull { it.ticket_line_id == ticketLine }?.let { rl -> db.receipts().taxesOf(rl.id).map { TaxRow(it.tax_id, it.rate_bp, it.type) } }.orEmpty()
        else db.catalog().lineTaxes(ticketLine).map { TaxRow(it.tax_id, it.rate_bp, it.type) }

    // The lines of a receipt that can still be given back, or null when the
    // receipt can only be refunded whole.
    suspend fun refundable(receiptId: String): List<RefundLine>? {
        val orig = db.ops().receipt(receiptId) ?: return null
        if (shares(orig) == null) return null
        val done = db.ops().refundedQty(receiptId).associate { it.line_id to it.total.toInt() }
        return db.receipts().lines(receiptId).map {
            val tl = db.tickets().line(it.ticket_line_id!!)
            RefundLine(it.ticket_line_id, it.name_snapshot, it.qty, done[it.ticket_line_id] ?: 0, tl?.item_id, tl?.variant_id)
        }
    }

    // The other sizes and colours a returned line can be swapped for (0109):
    // the product's other live variants, by order line. Empty for a product
    // without variants.
    suspend fun swapsFor(lines: List<RefundLine>): Map<String, List<ReturnRules.Variant>> =
        lines.filter { it.itemId != null && it.variantId != null }.associate { l ->
            l.id to ReturnRules.swaps(l.variantId, db.retail().variantsOf(l.itemId!!).map { ReturnRules.Variant(it.id, it.name, it.deleted_at != null) })
        }

    // What giving these back comes to: line id to quantity, in thousandths.
    suspend fun refundQuote(receiptId: String, picks: Map<String, Int>): Long {
        val orig = db.ops().receipt(receiptId) ?: return 0
        val shares = shares(orig) ?: return 0
        val done = db.ops().refundedQty(receiptId).associate { it.line_id to it.total.toInt() }
        return shares.sumOf { s -> picks[s.line.id]?.takeIf { it > 0 }?.let { q -> RefundCalc.parts(s, done[s.line.id] ?: 0, q).total } ?: 0L }
    }

    // Who may take goods back: inside the window whoever is at the till, past it
    // the right to refund, held or approved. The window is the shop's days to
    // return, or the date printed on the gift receipt the goods came back on.
    fun allowReturn(settings: PosSettings, soldAt: Long, slip: com.restopos.core.database.GiftReceiptEntity?, approver: StaffMember?) {
        val now = System.currentTimeMillis()
        when {
            slip != null -> if (GiftReceipts.past(slip, now)) staff.allow("sale.refund", "exchange past the gift receipt's date", approver)
            !settings.retail || ReturnRules.pastWindow(soldAt, now, settings.returnDays) ->
                staff.allow("sale.refund", if (settings.retail && settings.returnDays > 0) "return past the ${settings.returnDays}-day window" else "refund", approver)
        }
    }

    // A refund gives a receipt back, whole or in part, in the payment type
    // chosen. picks names what comes back (order line id to quantity, in
    // thousandths); with none, everything not yet given back does. The server
    // works the amount out from the receipt itself and refuses one that is a
    // cent off; the till works out the same amount (RefundCalc), because it is
    // what the cashier hands over, online or not.
    // restock: the goods go back on the shelf. Off (they are faulty), the
    // server takes them back and writes them off as damaged; this till's copy
    // of the shelf is then left as it is.
    // toExchange: the part that pays for a new sale instead of going back to
    // the customer (an exchange, core/data/Exchange.kt). It leaves through the
    // shop's exchange payment type; only the rest goes back in the type chosen.
    // note: the part kept for the customer on a credit note (server 0109),
    // written here with its refund, under the refund's own number.
    // quiet: nothing is printed or sent here; whoever asked does both.
    // openDrawer: off while the money stays in it, to be settled with what the
    // customer takes instead (takeBack, EditNote).
    // gift: the gift receipt it was brought back on (its id). Its slip goes to someone other than
    // who paid, so it leaves out who that was, their points and their account.
    suspend fun refund(
        receiptId: String, reason: String, paymentTypeId: String, approver: StaffMember? = null, picks: Map<String, Int>? = null, restock: Boolean = true,
        toExchange: Long = 0, quiet: Boolean = false, note: NoteSpec? = null, openDrawer: Boolean = true, gift: String? = null,
    ): Result<ReceiptEntity> = runCatching {
        require(reason.isNotBlank()) { "Say why it is refunded" }
        val orig = db.ops().receipt(receiptId) ?: error("That receipt is not on this tablet")
        require(orig.type == "sale") { "A refund cannot be refunded" }
        // A shop's return window (0109): inside it whoever is at the till
        // returns alone; past it, and always with a window of 0, the right to
        // refund is needed, held or approved. A restaurant: as it always was.
        val settings = PosSettings.parse(db.ops().settings())
        // On a gift receipt the date printed on it is the window (0167).
        val slip = gift?.let { db.gifts().slip(it) ?: error("That gift receipt is not on this till") }
        require(slip == null || slip.receipt_id == receiptId) { "That gift receipt is for another sale" }
        allowReturn(settings, orig.device_time, slip, approver)
        val already = db.ops().refundedOf(receiptId)
        val shares = shares(orig)
        val done = db.ops().refundedQty(receiptId).associate { it.line_id to it.total.toInt() }
        // what comes back of each line; without the lines, the whole receipt and only once
        val back: List<Pair<RefundCalc.Share, Int>>? = shares?.mapNotNull { s ->
            val left = s.line.qty - (done[s.line.id] ?: 0)
            val q = if (picks == null) left else (picks[s.line.id] ?: 0)
            require(q in 0..left) { "More than is left of a line cannot be refunded" }
            if (q > 0) s to q else null
        }
        if (back == null) {
            require(picks == null) { "This receipt can only be refunded whole" }
            require(db.ops().refundCount(receiptId) == 0) { "This receipt was already refunded" }
        } else {
            require(back.isNotEmpty()) { if (picks == null) "This receipt was already refunded" else "Pick what is refunded" }
        }
        val parts = back?.fold(RefundCalc.Parts()) { acc, (s, q) -> acc + RefundCalc.parts(s, done[s.line.id] ?: 0, q) }
        val amount = parts?.total ?: orig.total
        val paid = db.receipts().payments(receiptId).sumOf { it.amount }
        require(paid >= orig.total && already + amount <= paid) { "This receipt was not paid in full. Check it in the back office first." }
        val type = db.ops().paymentType(paymentTypeId) ?: error("Pick how the money goes back")
        // A sale on account (0114): what comes back comes off what its bill
        // still owes first; that moves no money, so the return policy does not
        // ask about it. Only the rest is money.
        val bill = db.accounts().bill(orig.id)
        val accountType = if (bill != null) db.accounts().paymentType() ?: error("This till has not been sent the shop's On account payment type yet. Let it sync.") else null
        val offBill = if (bill != null) AccountRules.offBill(amount, bill.owed) else 0L
        require(toExchange + (note?.amount ?: 0L) <= amount - offBill) { "${com.restopos.core.common.Money.format(offBill)} of this comes off what the customer still owes on account. Return it instead of exchanging." }
        require(toExchange in 0..amount) { "More than comes back cannot go to the new sale" }
        val exchange = if (toExchange > 0) db.ops().exchangeType() ?: error("This till has no Exchange payment type") else null
        val toNote = note?.amount ?: 0L
        require(toNote >= 0 && toExchange + toNote <= amount) { "More than comes back cannot be kept" }
        require(toNote == 0L || (toExchange > 0 && settings.returns == "credit")) { "A credit note only comes out of an exchange" }
        val noteType = if (toNote > 0) db.notes().paymentType() ?: error("This till has not been sent the shop's Credit note payment type yet. Let it sync.") else null
        // what goes back to the customer
        val rest = amount - offBill - toExchange - toNote
        require(rest == 0L || type.kind != "exchange") { "Pick how the money goes back" }
        // money back only where the shop refunds (0109)
        require(rest == 0L || settings.returns == "refund") { "This shop does not refund. Exchange instead." }
        val tenant = session.tenantId() ?: error("no tenant")
        val store = session.storeId() ?: error("no store")
        val deviceId = session.deviceId() ?: error("no device")
        val device = db.catalog().device(deviceId) ?: error("no device")
        val storeRow = db.catalog().store(store) ?: error("no store")
        val seq = device.last_receipt_seq + 1
        val number = "${storeRow.code}-${device.code}-R${seq.toString().padStart(6, '0')}"
        val noteNumber = ReturnRules.noteNumber(number)
        // Loyalty points (0128): this refund's share of what the sale earned
        // (taken back) and of what it used (given back), by its subtotal; the
        // refund that leaves nothing of the sale settles what is left of both.
        val last = back == null || shares.orEmpty().all { s ->
            (done[s.line.id] ?: 0) + (back.firstOrNull { it.first.line.id == s.line.id }?.second ?: 0) >= s.line.qty
        }
        val pointsDone = db.ops().pointsBackOf(orig.id)
        val refundSub = parts?.sub ?: orig.subtotal
        val pointsTaken = if (orig.customer_id == null) 0L else LoyaltyRules.share(orig.points_earned, refundSub, orig.subtotal, last, orig.points_earned + pointsDone.earned)
        val pointsBack = if (orig.customer_id == null) 0L else LoyaltyRules.share(orig.points_used, refundSub, orig.subtotal, last, orig.points_used + pointsDone.used)
        val pointsMoved = pointsTaken > 0 || pointsBack > 0
        val pointsOf = if (pointsMoved) orig.customer_id?.let { db.customers().customer(it) } else null
        val id = Uuid7.next()
        val now = System.currentTimeMillis()
        val was = docFor(orig)
        val sold = db.receipts().lines(orig.id)
        // the slip says what came back: the lines given back, with what each was charged
        val slipLines = if (back == null) was.lines else back.map { (s, q) ->
            val i = sold.indexOfFirst { it.ticket_line_id == s.line.id }
            val name = sold.getOrNull(i)?.name_snapshot ?: "Item"
            val amount = RefundCalc.parts(s, done[s.line.id] ?: 0, q).sub
            (was.lines.getOrNull(i)?.takeIf { was.lines.size == sold.size } ?: com.restopos.core.print.DocLine(q, name, amount)).copy(qty = q, amount = amount)
        }
        val partial = parts != null && amount != orig.total
        val names = db.ops().allTaxes().associateBy { it.id }
        val slipTaxes = if (!partial) was.taxes else {
            val out = LinkedHashMap<String, com.restopos.core.print.DocTax>()
            back!!.forEach { (s, q) ->
                val p = RefundCalc.parts(s, done[s.line.id] ?: 0, q)
                val rows = taxRows(orig, s.line.id)
                val one = rows.singleOrNull()
                val key = one?.tax_id ?: "tax"
                val cur = out[key]
                out[key] = com.restopos.core.print.DocTax(one?.let { names[it.tax_id]?.name } ?: "Tax", one?.rate_bp ?: 0, (cur?.amount ?: 0) + p.tax, rows.none { it.type == "added" })
            }
            out.values.filter { it.amount != 0L }
        }
        val doc = was.copy(
            kind = "refund", number = number, time = now, cashier = staff.current.value?.employee?.name,
            lines = slipLines, taxes = slipTaxes,
            subtotal = parts?.sub ?: was.subtotal,
            discounts = if (!partial) was.discounts else listOfNotNull(parts!!.disc.takeIf { it != 0L }?.let { com.restopos.core.print.DocAmount("Discount", it) }),
            service = parts?.svc ?: was.service, rounding = parts?.rnd ?: was.rounding, total = amount,
            payments = listOfNotNull(
                if (offBill > 0) DocPayment("Off the bill on account", offBill) else null,
                if (toExchange > 0) DocPayment("Exchange, to the new sale", toExchange) else null,
                if (toNote > 0) DocPayment("Credit note, kept for the customer", toNote, reference = noteNumber) else null,
                if (rest > 0) DocPayment(type.name, rest) else null,
            ),
            refundOf = orig.number, reason = reason.trim(),
            // a return off a bill on account (0114): what the customer owes on account after it
            owed = if (offBill > 0 && bill?.customer_id != null) db.accounts().balance(bill.customer_id) - offBill else null,
            // the points the sale earned are not this paper's; what the refund moved is
            pointsEarned = null,
            pointsTaken = pointsTaken.takeIf { it > 0 }, pointsBack = pointsBack.takeIf { it > 0 },
            // an exchange's slip says none: its new sale's receipt, printed after it, has the balance after both
            pointsBalance = pointsOf?.takeIf { toExchange == 0L }?.let { it.points + pointsBack - pointsTaken },
        ).let { if (slip != null) it.copy(customer = null, owed = null, pointsTaken = null, pointsBack = null, pointsBalance = null) else it }
        val refund = ReceiptEntity(
            id, tenant, store, deviceId, orig.ticket_id, number, type = "refund", refund_of = orig.id,
            subtotal = parts?.sub ?: orig.subtotal, discount_total = parts?.disc ?: orig.discount_total, tax_total = parts?.tax ?: orig.tax_total,
            service_charge = parts?.svc ?: orig.service_charge, rounding = parts?.rnd ?: orig.rounding, total = amount, device_time = now, doc = docs.encode(doc),
            customer_id = if (pointsMoved) orig.customer_id else null, points_earned = -pointsTaken, points_used = -pointsBack,
        )
        // A Premium MRA client's refund is made into its credit note here (a
        // training one into a training invoice), before anything is written.
        // A refund of the whole sale is the sale's own lines again.
        val whole = back != null && shares != null && back.size == shares.size && back.all { (s, q) -> (done[s.line.id] ?: 0) == 0 && q == s.line.qty }
        val invoice = mra.refund(
            settings, device, storeRow, id, number, now, orig.id, orig.number, orig.discount_total, orig.service_charge, sold,
            back?.map { (s, q) -> Triple(s.line.id, q, RefundCalc.parts(s, done[s.line.id] ?: 0, q)) }, whole || back == null, reason,
            listOfNotNull(
                if (offBill > 0) "account" to offBill else null, if (toExchange > 0) "exchange" to toExchange else null,
                if (toNote > 0) "credit_note" to toNote else null, if (rest > 0) type.kind to rest else null,
            ),
            staff.current.value?.employee?.name,
        )
        if (invoice is com.restopos.core.mra.MraIssuer.Refused) error(invoice.why)
        val issued = invoice as? com.restopos.core.mra.MraIssuer.Ready
        // a tablet that is setting up writes down what comes back on the shelf, for Go live
        val trial = db.tryingOut(session)
        db.withTransaction {
            db.receipts().insertReceipt(refund)
            if (pointsOf != null && pointsBack != pointsTaken) db.customers().addPoints(pointsOf.id, pointsBack - pointsTaken)
            db.receipts().insertLines(
                if (back == null) sold.map { ReceiptLineEntity(Uuid7.next(), tenant, id, it.name_snapshot, it.unit_price, it.qty, it.ticket_line_id, it.list_price, it.price_kind, it.price_label) }
                else back.mapNotNull { (s, q) -> sold.firstOrNull { it.ticket_line_id == s.line.id }?.let { ReceiptLineEntity(Uuid7.next(), tenant, id, it.name_snapshot, it.unit_price, q, s.line.id, it.list_price, it.price_kind, it.price_label) } },
            )
            // what came back is on this till's copy of the shelf again, unless it is not being put back
            if (restock) {
                val returned = if (back == null) sold.mapNotNull { r -> r.ticket_line_id?.let { db.tickets().line(it) }?.let { it to r.qty } }
                else back.mapNotNull { (s, q) -> db.tickets().line(s.line.id)?.let { it to q } }
                db.moveStock(store, returned, noted = if (trial) "refund" else null)
            }
            db.receipts().insertPayments(listOfNotNull(
                if (offBill > 0 && accountType != null) ReceiptPaymentEntity(Uuid7.next(), tenant, id, accountType.id, offBill) else null,
                if (exchange != null) ReceiptPaymentEntity(Uuid7.next(), tenant, id, exchange.id, toExchange) else null,
                if (noteType != null) ReceiptPaymentEntity(Uuid7.next(), tenant, id, noteType.id, toNote, reference = noteNumber) else null,
                if (rest > 0) ReceiptPaymentEntity(Uuid7.next(), tenant, id, type.id, rest) else null,
            ))
            // what came off the bill (0114)
            if (offBill > 0 && bill != null) db.accounts().upsertBills(listOf(bill.copy(returned = bill.returned + offBill)))
            // the credit note, under the refund's number, with the refund that backs it
            if (note != null && noteType != null) {
                db.notes().upsert(listOf(CreditNoteEntity(note.id, tenant, store, deviceId, noteNumber, toNote, toNote, id, note.customerId, note.validTo, issued_by = staff.id(), created_at = now)))
            }
            // what came back is no longer on the gift receipt
            if (slip != null) db.gifts().upsert(listOf(GiftReceipts.after(slip, back?.associate { (s, q) -> s.line.id to q })))
            db.catalog().upsertDevices(listOf((issued?.device ?: device).copy(last_receipt_seq = seq)))
            issued?.let { db.mra().insert(it.entity) }
            db.outbox().enqueue(op("refund.create", buildJsonObject {
                put("id", id); put("refund_of", orig.id); put("store_id", store); put("device_id", deviceId)
                put("number", number); put("device_seq", seq); put("reason", reason.trim())
                put("device_time", Instant.ofEpochMilli(now).toString())
                // named lines only when some of the receipt stays: with none the server gives back everything that is left
                if (picks != null && back != null) put("lines", buildJsonArray {
                    back.forEach { (s, q) -> add(buildJsonObject { put("ticket_line_id", s.line.id); put("qty", q) }) }
                })
                put("payments", buildJsonArray {
                    if (offBill > 0 && accountType != null) add(buildJsonObject { put("payment_type_id", accountType.id); put("amount", offBill) })
                    if (exchange != null) add(buildJsonObject { put("payment_type_id", exchange.id); put("amount", toExchange) })
                    if (noteType != null) add(buildJsonObject { put("payment_type_id", noteType.id); put("amount", toNote); put("reference", noteNumber) })
                    if (rest > 0) add(buildJsonObject { put("payment_type_id", type.id); put("amount", rest) })
                })
                // the note itself, in the same operation: the server writes it with the refund or refuses both
                if (note != null && noteType != null) put("credit_note", buildJsonObject {
                    put("id", note.id); put("number", noteNumber); put("amount", toNote)
                    note.validTo?.let { put("valid_to", it) }; note.customerId?.let { put("customer_id", it) }
                })
                staff.approvedBy("sale.refund", approver)?.let { put("approved_by", it) }
                if (!restock) put("restock", false)
                if (slip != null) put("gift", buildJsonObject { put("id", slip.id); put("code", slip.code) })
                if (pointsMoved) put("points", buildJsonObject {
                    put("customer_id", orig.customer_id!!); put("taken", pointsTaken); put("back", pointsBack)
                })
            }))
            issued?.let { db.outbox().enqueue(op("mra.record", com.restopos.core.mra.MraIssue.record(it.entity))) }
        }
        if (!quiet) {
            pushNow(context)
            val drawer = openDrawer && type.opens_drawer && (rest > 0 || offBill == 0L)
            if (issued == null) {
                docs.print(doc, openDrawer = drawer).onFailure { printing.report(it.message ?: "The refund slip did not print") }
            } else {
                // a credit note waits for the MRA, up to about 10 seconds: behind, not holding the screen
                printing.scope.launch {
                    runCatching {
                        waitForMra(id)
                        docs.print(doc.copy(fiscal = fiscalOf(id)), openDrawer = drawer).onFailure { printing.report(it.message ?: "The refund slip did not print") }
                    }
                }
            }
        }
        refund
    }

    // A restaurant's receipt cancelled, or items taken off it once it is paid:
    // the refund, and then the rest of the house is told. An issued receipt is
    // never erased, so cancelling is giving back all that is left of it.
    // tellKitchen: what came back is still being made: its printers get a VOID
    // ticket, its screens strike it through. A takeaway leaves the board once
    // nothing of its order is left. None of that can undo the refund, which is
    // written first; a printer that does not answer is said on the screen.
    suspend fun takeBack(
        receiptId: String, reason: String, paymentTypeId: String, approver: StaffMember? = null, picks: Map<String, Int>? = null, tellKitchen: Boolean = true, openDrawer: Boolean = true,
    ): Result<ReceiptEntity> = refund(receiptId, reason, paymentTypeId, approver, picks, openDrawer = openDrawer).onSuccess { back ->
        runCatching {
            val t = db.tickets().ticket(back.ticket_id) ?: return@runCatching
            val all = db.tickets().allLines(t.id).filter { it.voided_at == null }
            val gone = if (all.isEmpty()) emptyMap() else db.service().givenBack(all.map { it.id }, 0).associate { it.line_id to it.total.toInt() }
            // the board first: an order with nothing left is not "ready" because its last ticket went
            if (t.stage != null && t.stage != "done" && all.isNotEmpty() && all.all { it.paid && (gone[it.id] ?: 0) >= it.qty }) tickets.setStage(t.id, "done")
            if (!tellKitchen) return@runCatching
            val lines = db.receipts().lines(back.id).mapNotNull { r ->
                val l = r.ticket_line_id?.let { id -> all.firstOrNull { it.id == id } }?.takeIf { it.sent_to_kitchen_at != null } ?: return@mapNotNull null
                kitchen.stopped(l, r.qty, (gone[l.id] ?: 0) >= l.qty)
                l.copy(qty = r.qty)
            }
            if (lines.isNotEmpty()) printing.scope.launch { runCatching { docs.kitchen(t, lines, "VOID").errors.forEach { printing.report(it) } } }
        }.onFailure { printing.report("The refund is made, but the kitchen was not told: ${it.message ?: "tell it yourself"}") }
    }

    // A bill rung up under the wrong payment type. The amount never changes;
    // the server keeps who corrected it and when.
    suspend fun correctPayment(receiptId: String, from: String, to: String, approver: StaffMember? = null): Result<Unit> = runCatching {
        require(from != to) { "Pick a different payment type" }
        staff.allow("payment.correct", "correct a payment type", approver)
        val r = db.ops().receipt(receiptId) ?: error("That receipt is not on this tablet")
        val names = db.ops().allPaymentTypes().associateBy { it.id }
        // what an exchange settled, a credit note covered or a deposit paid was never money taken at the
        // counter: it is not corrected into cash, nor cash into it (the server refuses it the same way)
        val fixed = setOf("exchange", "credit_note", "deposit", "account")
        require(names[from]?.kind !in fixed && names[to]?.kind !in fixed) { "That payment cannot be changed: it was not money taken here" }
        val now = Instant.now().toString()
        db.withTransaction {
            require(db.ops().retypePayments(receiptId, from, to) > 0) { "This receipt has no payment of that type" }
            docs.decode(r.doc)?.let { d ->
                val old = names[from]?.name
                val cash = names[to]?.kind == "cash"
                db.ops().setDoc(receiptId, docs.encode(d.copy(payments = d.payments.map {
                    if (it.name != old) it
                    else it.copy(name = names[to]?.name ?: it.name, tendered = if (cash) it.tendered else null, change = if (cash) it.change else 0)
                })))
            }
            // what it was paid by is rewritten above: written down for the Resettlement report
            db.log().add(TillLogEntity(Uuid7.next(), System.currentTimeMillis(), "payment", staff.id(), staff.approvedBy("payment.correct", approver), receipt_id = receiptId, was = names[from]?.name ?: "Another type", became = names[to]?.name ?: "Another type"))
            db.outbox().enqueue(op("payment.correct", buildJsonObject {
                put("id", Uuid7.next()); put("receipt_id", receiptId)
                put("from_payment_type_id", from); put("to_payment_type_id", to); put("corrected_at", now)
                staff.approvedBy("payment.correct", approver)?.let { put("approved_by", it) }
            }))
        }
        pushNow(context)
    }

    // A customer's loyalty card (0128), on the receipt printer.
    suspend fun printCard(customerId: String): Result<Unit> = runCatching {
        val c = db.customers().customer(customerId) ?: error("That customer is not on this tablet")
        val card = c.card ?: error("Give ${c.name} a card number first")
        val p = printing.receiptPrinter() ?: error("This till has no receipt printer. Add one in Settings, Printers.")
        val store = session.storeId()?.let { db.catalog().store(it) }
        val business = PosSettings.parse(db.ops().settings()).companyName.ifBlank { store?.name ?: "EasyPay" }
        printing.send(p, Docs.card(business, c.name, card, printing.paper(p)), "Loyalty card").getOrThrow()
    }

    suspend fun test(printerId: String): Result<Unit> = runCatching {
        val p = printing.printers().firstOrNull { it.id == printerId } ?: error("That printer is switched off or was removed")
        printing.send(p, Docs.test(p.name, printing.paper(p)), "Test print").getOrThrow()
    }
}
