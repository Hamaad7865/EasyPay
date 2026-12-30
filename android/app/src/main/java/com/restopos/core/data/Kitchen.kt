package com.restopos.core.data

import android.content.Context
import androidx.room.withTransaction
import com.restopos.core.common.Uuid7
import com.restopos.core.database.KdsOutEntity
import com.restopos.core.database.KdsTicketEntity
import com.restopos.core.database.ModRow
import com.restopos.core.database.OutboxEntity
import com.restopos.core.database.TicketEntity
import com.restopos.core.database.TicketLineEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.kitchen.Parts
import com.restopos.core.kitchen.ScreenKick
import com.restopos.core.kitchen.Wire
import com.restopos.core.kitchen.WireMark
import com.restopos.core.sync.SessionStore
import com.restopos.core.sync.pushNow
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject
import javax.inject.Singleton

// What the kitchen is told besides the items: the order's remark, and for a
// takeaway or delivery who to ring and where it goes. The same words on the
// kitchen's paper and on a kitchen screen.
internal fun kitchenRemark(t: TicketEntity): String? =
    listOfNotNull(t.note, t.phone?.let { "Tel $it" }, t.address).joinToString(" · ").ifEmpty { null }

// A line's add-ons as the kitchen reads them: a line for each add-on group,
// its choices side by side in the order they were picked ("Mayo, Chili").
// One whose group is not known (taken off the menu since) has a line of its
// own. The customer's receipt has them all on one line (Docs.page).
internal fun kitchenMods(rows: List<ModRow>, times: String = " x "): List<String> {
    val out = LinkedHashMap<Any, MutableList<String>>()
    rows.forEachIndexed { i, r ->
        out.getOrPut(r.group_id ?: i) { ArrayList() }.add(if (r.qty > 1) "${r.qty}$times${r.name}" else r.name)
    }
    return out.values.map { it.joinToString(", ") }
}

// The same for any number of lines at once, by line.
internal suspend fun kitchenModsOf(db: TillDatabase, lineIds: List<String>, times: String = " x "): Map<String, List<String>> {
    val rows = ArrayList<ModRow>()
    lineIds.chunked(800).forEach { rows += db.service().modRows(it) }
    return rows.groupBy { it.line_id }.mapValues { kitchenMods(it.value, times) }
}

// What a kitchen screen shows under a line: those lines, then the kitchen note.
internal fun kitchenDetail(mods: List<String>, note: String?): String =
    (mods + listOfNotNull(note?.takeIf { it.isNotBlank() })).joinToString("\n")

// The kitchen display. Every send of an order is one ticket on it: the same
// lines the kitchen printer gets on one paper. The cooks tick lines off, bump
// the ticket when it is at the pass, and can call the last one back.
// A takeaway or delivery follows its tickets along the board: in the kitchen
// once it is sent, ready once its last ticket is bumped.
//
// A restaurant may also have kitchen screens: tablets in the kitchen, each
// shown its own part of a ticket (core/kitchen). What the cooks do there
// arrives here (setDone, bumpPart, recallPart) and is recorded as a tap on
// this till's own Kitchen screen is; what is done on this till's screen, and
// a void, is owed to the screens that hold the line (kds_out) and sent to
// them by ScreenLink. This till stays the one place that tells the server.
@Singleton
class Kitchen @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val staff: StaffSession,
    private val tickets: TicketRepository,
    private val kick: ScreenKick,
    @ApplicationContext private val context: Context,
) {
    private fun op(type: String, payload: JsonObject) = OutboxEntity(Uuid7.next(), type, payload.toString(), employee_id = staff.id())

    // The ticket a send will go on. Made before the send is recorded, so the
    // day's ticket number is taken outside the database transaction.
    suspend fun prepare(ticketId: String): KdsTicketEntity? {
        val t = db.tickets().ticket(ticketId) ?: return null
        val table = t.table_id?.let { db.tables().table(it)?.name }
        val type = t.dining_option_id?.let { db.ops().dining(it) }
        val waiter = t.opened_by?.let { db.staff().employee(it)?.name } ?: staff.current.value?.employee?.name
        return KdsTicketEntity(
            Uuid7.next(), ticketId, session.nextNumber("K"), table ?: t.order_no ?: t.name ?: "Counter",
            type?.name ?: if (table != null) "Dine-in" else "Counter", t.covers.takeIf { table != null },
            waiter = waiter, remark = kitchenRemark(t), pickup = Pickup.says(type?.kind, t.due_at),
        )
    }

    // Called inside the transaction that marks the lines as sent.
    suspend fun put(ticket: KdsTicketEntity?, lineIds: List<String>) {
        if (ticket == null || lineIds.isEmpty()) return
        db.service().upsertKds(ticket)
        db.service().putOnKds(lineIds, ticket.id)
    }

    // A takeaway that has just gone to the kitchen moves along the board; one
    // that was ready and had a dish added goes back to the kitchen, and turns
    // ready again (with its sound) when that is bumped. It stayed Ready while
    // the kitchen cooked the addition, and nothing sounded when it was done.
    suspend fun afterSend(ticketId: String) {
        val stage = db.tickets().ticket(ticketId)?.stage
        if (stage == "new" || stage == "ready") tickets.setStage(ticketId, "kitchen")
    }

    private suspend fun mark(lineIds: List<String>, status: String) {
        if (lineIds.isEmpty()) return
        db.outbox().enqueue(op("kitchen.mark", buildJsonObject {
            put("status", status)
            put("line_ids", buildJsonArray { lineIds.forEach { add(it) } })
        }))
    }

    // A mark is owed to every kitchen screen that has a part of the ticket,
    // and for a line's mark holds that line; not to the screen it came from.
    private suspend fun owe(kdsId: String?, mark: WireMark, from: String? = null) {
        if (kdsId == null) return
        val to = db.service().partsOf(kdsId).filter { it.screen_id != from && (mark.line == null || Parts.lineIds(it).contains(mark.line)) }
        if (to.isNotEmpty()) db.service().addOut(to.map { KdsOutEntity(screen_id = it.screen_id, mark = Wire.encodeMark(mark)) })
    }

    // A cook taps a line on this till's Kitchen screen: done, or not done after all.
    suspend fun toggle(lineId: String) {
        val line = db.tickets().line(lineId) ?: return
        setDone(lineId, !line.kitchen_done)
    }

    // A line is done, or is not: said on this till's screen, or by a kitchen
    // screen (`from`, which is then not told what it said itself). Said
    // again, it changes nothing and tells nobody.
    suspend fun setDone(lineId: String, done: Boolean, from: String? = null) {
        val line = db.tickets().line(lineId) ?: return
        if (line.kitchen_done == done) return
        db.withTransaction {
            db.service().setKitchenDone(lineId, done)
            mark(listOf(lineId), if (done) "done" else "sent")
            owe(line.kds_id, WireMark(line = lineId, done = done), from)
        }
        pushNow(context)
        kick.now()
    }

    // A line the kitchen already has was voided: the screens that hold it
    // show it struck through. The kitchen's paper gets its VOID ticket as before.
    suspend fun voided(line: TicketLineEntity) {
        if (line.kds_id == null) return
        owe(line.kds_id, WireMark(line = line.id, voided = true))
        kick.now()
        // a ticket with nothing left on it to make no longer holds a takeaway
        // back from Ready (it is not shown, and was still counted as open)
        if (db.tickets().allLines(line.ticket_id).any { it.voided_at == null && it.deleted_at == null }) done(line.kds_id, line.ticket_id)
    }

    // A line taken off an order that is already paid (its receipt cancelled,
    // or edited): a paid line cannot be voided, so it is taken off its kitchen
    // ticket instead. The screens that hold it show it struck through, as a
    // void; one of which only some came back is shown again with what is
    // left. back: how much, in thousandths; gone: none of the line is left.
    // A ticket already at the pass is left as it is.
    suspend fun stopped(line: TicketLineEntity, back: Int, gone: Boolean) {
        val kds = db.service().kds(line.kds_id ?: return) ?: return
        if (kds.bumped_at != null) return
        db.withTransaction {
            if (gone) {
                owe(kds.id, WireMark(line = line.id, voided = true))
                db.service().offKds(line.id)
                mark(listOf(line.id), "bumped")
            } else {
                val again = db.service().partsOf(kds.id).mapNotNull { Parts.fewer(it, line.id, back / 1000) }
                if (again.isNotEmpty()) db.service().upsertParts(again)
                // written again as it is, so that this till's Kitchen screen looks again
                db.service().upsertKds(kds)
            }
        }
        pushNow(context)
        kick.now()
        // what is left of the order may be all cooked already
        if (gone && db.tickets().allLines(line.ticket_id).any { it.voided_at == null && it.deleted_at == null && it.kds_id != null }) done(kds.id, line.ticket_id)
    }

    private val _ready = MutableSharedFlow<String>(extraBufferCapacity = 16)
    // Food the kitchen has just finished, in words ("Table 5: food is ready").
    // The till says so with a sound, whichever of its screens is open, and
    // counts it on the Board key until it is served or handed over.
    val ready: SharedFlow<String> = _ready

    // The ticket leaves this till's screen; a takeaway whose last ticket it
    // was is marked ready. True when the till has said so.
    private suspend fun done(kdsId: String, ticketId: String): Boolean {
        val t = db.tickets().ticket(ticketId) ?: return false
        if (t.stage == "kitchen" && db.service().kdsOpenFor(ticketId) == 0) {
            tickets.setStage(ticketId, "ready")
            // The sound is made here and not by whichever screen is open: a
            // till that has locked itself still hears from its kitchen
            // screens, and whoever is near it should hear that the food is up.
            com.restopos.core.common.Chime.ready()
            _ready.tryEmit(OrderTrack.says("takeaway", t.order_no ?: t.name ?: "A takeaway"))
            return true
        }
        return false
    }

    // A table's or a quick sale's ticket has been bumped: said with the same
    // sound. Each send says so for itself, a table's drinks before its mains.
    // Nothing is said of a ticket whose every line was voided. True when it was said.
    private suspend fun tell(k: KdsTicketEntity): Boolean {
        val t = db.tickets().ticket(k.ticket_id) ?: return false
        val table = t.table_id?.let { db.tables().table(it)?.name }
        val kind = t.dining_option_id?.let { db.ops().dining(it)?.kind } ?: if (table != null) "dine" else "counter"
        if (OrderTrack.ownStage(kind) || t.status == "cancelled" || db.service().linesOfKds(k.id).isEmpty()) return false
        com.restopos.core.common.Chime.ready()
        _ready.tryEmit(OrderTrack.says(kind, table?.let { com.restopos.core.common.tableLabel(it) } ?: k.label))
        return true
    }

    // The food is with the guest: its tickets leave the board.
    suspend fun served(kdsIds: List<String>) = db.service().setServed(kdsIds, System.currentTimeMillis())

    // Bump on this till's Kitchen screen: the whole ticket is at the pass and
    // leaves the screen, and every kitchen screen's part of it with it. Marked
    // ready on the board or on Tables (`quiet`), whoever tapped it knows. Returns what
    // was bumped, or null when the till has already said it is ready: a second
    // message would cover the first.
    suspend fun bump(kdsId: String, quiet: Boolean = false): String? {
        val k = db.service().kds(kdsId) ?: return null
        val lines = db.service().linesOfKds(kdsId).map { it.id }
        val now = System.currentTimeMillis()
        db.withTransaction {
            db.service().setBumped(kdsId, now)
            db.service().setPartsBumped(kdsId, now)
            mark(lines, "bumped")
            owe(kdsId, WireMark(ticket = kdsId, bumped = true))
        }
        val said = done(kdsId, k.ticket_id) || (!quiet && k.bumped_at == null && tell(k))
        pushNow(context)
        kick.now()
        return k.label.takeIf { !said }
    }

    // Bump on this till's Kitchen screen with one station picked: the card
    // shows only that station's lines, and only they are at the pass. They are
    // done; a kitchen screen's own part is bumped with them; and the ticket
    // leaves when nothing on it is left to make. Until now it bumped the whole
    // ticket and told every kitchen screen, so the grill's card went before the
    // burger was made because the bar had bumped its drinks.
    suspend fun bumpStation(kdsId: String, station: String, lineIds: List<String>): String? {
        val k = db.service().kds(kdsId) ?: return null
        lineIds.forEach { setDone(it, true) }
        if (db.service().partsOf(kdsId).any { it.screen_id == station }) bumpPart(kdsId, station, System.currentTimeMillis())
        val left = db.service().linesOfKds(kdsId).filter { !it.kitchen_done && it.voided_at == null && it.deleted_at == null }
        if (left.isEmpty() && db.service().kds(kdsId)?.bumped_at == null) return bump(kdsId)
        return k.label
    }

    // Bump on a kitchen screen: that screen's part is at the pass. Another
    // screen's part of the same ticket stays where it is. The ticket leaves
    // this till's screen when every part of it has been bumped (Parts).
    suspend fun bumpPart(kdsId: String, screenId: String, at: Long) {
        val k = db.service().kds(kdsId) ?: return
        val part = db.service().partsOf(kdsId).firstOrNull { it.screen_id == screenId } ?: return
        if (part.bumped_at != null) return
        val mine = Parts.lineIds(part).toSet()
        val lines = db.service().linesOfKds(kdsId).filter { it.id in mine }.map { it.id }
        var all = false
        db.withTransaction {
            db.service().setPartBumped(kdsId, screenId, at)
            mark(lines, "bumped")
            all = Parts.ticketBumped(db.service().partsOf(kdsId))
            if (all) db.service().setBumped(kdsId, at)
        }
        if (all) {
            done(kdsId, k.ticket_id)
            if (k.bumped_at == null) tell(k)
        }
        pushNow(context)
    }

    // Recall on this till's Kitchen screen: the ticket bumped last comes
    // back, as it was, on this screen and on every kitchen screen's.
    suspend fun recall(): String? {
        val k = db.service().lastBumped(System.currentTimeMillis() - 12 * 3_600_000L) ?: return null
        val lines = db.service().linesOfKds(k.id)
        db.withTransaction {
            db.service().setBumped(k.id, null)
            db.service().setPartsBumped(k.id, null)
            mark(lines.filter { !it.kitchen_done }.map { it.id }, "sent")
            mark(lines.filter { it.kitchen_done }.map { it.id }, "done")
            owe(k.id, WireMark(ticket = k.id, bumped = false))
        }
        if (db.tickets().ticket(k.ticket_id)?.stage == "ready") tickets.setStage(k.ticket_id, "kitchen")
        pushNow(context)
        kick.now()
        return k.label
    }

    // Recall on a kitchen screen: its part is back on it, and the ticket is
    // back on this till's screen.
    suspend fun recallPart(kdsId: String, screenId: String) {
        val k = db.service().kds(kdsId) ?: return
        val part = db.service().partsOf(kdsId).firstOrNull { it.screen_id == screenId } ?: return
        if (part.bumped_at == null) return
        val mine = Parts.lineIds(part).toSet()
        val lines = db.service().linesOfKds(kdsId).filter { it.id in mine }
        db.withTransaction {
            db.service().setPartBumped(kdsId, screenId, null)
            db.service().setBumped(kdsId, null)
            mark(lines.filter { !it.kitchen_done }.map { it.id }, "sent")
            mark(lines.filter { it.kitchen_done }.map { it.id }, "done")
        }
        if (db.tickets().ticket(k.ticket_id)?.stage == "ready") tickets.setStage(k.ticket_id, "kitchen")
        pushNow(context)
    }

    // Tickets from days gone by are of no use to anyone, nor what a screen
    // was owed of them.
    suspend fun prune() {
        val before = System.currentTimeMillis() - 3 * 24 * 3_600_000L
        db.service().pruneKds(before)
        db.service().pruneParts(before)
    }
}
