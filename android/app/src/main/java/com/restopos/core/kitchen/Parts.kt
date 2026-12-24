package com.restopos.core.kitchen

import com.restopos.core.data.Routing
import com.restopos.core.database.KdsPartEntity
import com.restopos.core.database.KdsTicketEntity
import com.restopos.core.database.PrinterEntity
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive

// The till's side of a kitchen screen, as rules with nothing to do: what a
// send is as each screen's part of it, what a screen is still owed, when a
// kitchen ticket is done, how often to ask a screen, and what the cashier is
// told when one does not answer. ScreenLink does the work and asks here.
object Parts {
    // One send as each screen's part of it: the lines that go to that screen
    // (Routing.screenLines), with the ticket's head, written as it will be
    // sent and frozen. A later change to the menu or to what a screen shows
    // does not rewrite what the kitchen was told. A screen with nothing of
    // the send has no part.
    fun of(ticket: KdsTicketEntity, lines: List<Pair<WireLine, List<String>?>>, screens: List<PrinterEntity>, now: Long = System.currentTimeMillis()): List<KdsPartEntity> =
        Routing.screenLines(lines, screens).map { (screen, mine) ->
            KdsPartEntity(
                kds_id = ticket.id, screen_id = screen,
                payload = Wire.encodeTicket(WireTicket(ticket.id, ticket.no, ticket.label, ticket.kind, ticket.covers, ticket.waiter, ticket.remark, ticket.created_at, mine, ticket.pickup)),
                line_ids = buildJsonArray { mine.forEach { add(JsonPrimitive(it.id)) } }.toString(),
                created_at = now,
            )
        }

    // A part again under the order's new name (moved to another table, or put
    // onto another order), to be put again: a kitchen screen holds a frozen
    // copy of each ticket, and replaces it when it is put again, keeping what
    // the cooks ticked. Null when there is nothing to do: bumped, or already so.
    fun relabeled(part: KdsPartEntity, label: String): KdsPartEntity? {
        if (part.bumped_at != null) return null
        val t = Wire.decodeTicket(part.payload) ?: return null
        if (t.label == label) return null
        return part.copy(payload = Wire.encodeTicket(t.copy(label = label)), delivered = false)
    }

    // A line divided for a split check (TicketRepository.splitLine): `units`
    // of it are now the line `newId`. The part holding it is written again with
    // the two lines and put again, so a void or a tick on the new line reaches
    // the kitchen screen. Null when the part does not hold the line.
    fun divided(part: KdsPartEntity, lineId: String, newId: String, units: Int): KdsPartEntity? {
        val ids = lineIds(part)
        if (lineId !in ids || part.bumped_at != null) return null
        val t = Wire.decodeTicket(part.payload) ?: return null
        val lines = t.lines.flatMap { l ->
            if (l.id != lineId) listOf(l) else listOf(l.copy(qty = l.qty - units), l.copy(id = newId, qty = units))
        }
        return part.copy(
            payload = Wire.encodeTicket(t.copy(lines = lines)),
            line_ids = buildJsonArray { (ids + newId).forEach { add(JsonPrimitive(it)) } }.toString(),
            delivered = false,
        )
    }

    // Fewer of a line: some of it was taken off an order already paid
    // (Kitchen.stopped). The part is written again with what is left and put
    // again. Null when the part does not hold the line, or none of it would be
    // left (it is then struck through, as any line taken off).
    fun fewer(part: KdsPartEntity, lineId: String, units: Int): KdsPartEntity? {
        if (units <= 0 || lineId !in lineIds(part) || part.bumped_at != null) return null
        val t = Wire.decodeTicket(part.payload) ?: return null
        if (t.lines.none { it.id == lineId && it.qty > units }) return null
        return part.copy(payload = Wire.encodeTicket(t.copy(lines = t.lines.map { if (it.id == lineId) it.copy(qty = it.qty - units) else it })), delivered = false)
    }

    // the order's lines a part holds
    fun lineIds(part: KdsPartEntity): List<String> =
        runCatching { Json.parseToJsonElement(part.line_ids).jsonArray.map { it.jsonPrimitive.content } }.getOrDefault(emptyList())

    // What an exchange puts: the parts the screen has not confirmed. One the
    // cooks have bumped is never sent again. A kitchen tablet drops a request
    // longer than ScreenServer.MAX_LINE without answering, and a screen that
    // was off during service is owed many orders at once: they go a share at
    // a time (PUT_MOST bytes of them, at least one), the oldest first, and the
    // rest at the next exchange, a few seconds later.
    fun toPut(open: List<KdsPartEntity>): List<KdsPartEntity> {
        val owed = open.filter { !it.delivered && it.bumped_at == null }
        var size = 0
        return owed.takeWhile { p ->
            size += p.payload.toByteArray(Charsets.UTF_8).size
            size <= PUT_MOST || p === owed.first()
        }
    }

    // What goes with a part each time it is put: how its lines stand on the
    // till now. A part is frozen as it was sent; a line voided or ticked
    // since is not in it. Sent the first time this says nothing (nothing has
    // happened yet); sent again, to a tablet that was set up afresh or lost
    // the ticket, it stops a voided item coming back as one to cook.
    // `lines` is each line's id with whether it is done and whether it is voided.
    fun standing(lines: List<Triple<String, Boolean, Boolean>>): List<WireMark> =
        lines.flatMap { (id, done, voided) ->
            listOfNotNull(WireMark(line = id, voided = true).takeIf { voided }, WireMark(line = id, done = true).takeIf { done && !voided })
        }

    // The parts a screen confirmed once and no longer holds (`have` is what
    // it says it holds): they are owed again.
    fun lost(open: List<KdsPartEntity>, have: Collection<String>): List<String> {
        val held = have.toSet()
        return open.filter { it.delivered && it.bumped_at == null && it.kds_id !in held }.map { it.kds_id }
    }

    // A kitchen ticket is done, and leaves the till's own Kitchen screen,
    // when it has parts and every screen has bumped its own. A ticket with no
    // part on any screen is not done by this rule: it is bumped on the till.
    fun ticketBumped(parts: List<KdsPartEntity>): Boolean = parts.isNotEmpty() && parts.all { it.bumped_at != null }

    // How long before the till asks a screen again. While orders are open on
    // it, soon, so a tick or a bump is on the till in a few seconds; with
    // nothing open, now and then, for a recall. A screen that does not
    // answer is asked less and less often, so a tablet that is switched off
    // costs the till nothing.
    fun pause(openParts: Int, failures: Int): Long = when {
        failures > 0 -> BACK_OFF.getOrElse(failures - 1) { IDLE }
        openParts > 0 -> BUSY
        else -> IDLE
    }

    // What is wrong with a screen, in words a cashier can act on; null when
    // nothing is. `reply` is what it answered, null when nothing did.
    fun trouble(name: String, address: String?, reply: WireReply?, waiting: Int): String? {
        val screen = called(name)
        if (Wire.address(address) == null) return "$screen has no address the till can use. Set it in the back office, under Printers."
        if (reply == null) {
            val owed = when (waiting) { 0 -> ""; 1 -> " 1 order is waiting for it."; else -> " $waiting orders are waiting for it." }
            return "$screen is not answering at ${address?.trim()}.$owed Check that the kitchen tablet is on, has EasyPay open and is on the same Wi-Fi."
        }
        if (reply.ok) return null
        return when (reply.error) {
            Wire.OTHER_VERSION ->
                if (reply.v > Wire.VERSION) "This till's EasyPay is too old for $screen. Update EasyPay on this till."
                else "The EasyPay on $screen's tablet is too old for this till. Update EasyPay on the kitchen tablet."
            else -> "$screen refused this till: the pairing code is not the one its tablet shows. Check the code in the back office, under Printers."
        }
    }

    // "Grill" is "Grill screen"; one already named "Kitchen screen" is left as it is
    fun called(name: String): String = if (name.trim().lowercase().endsWith("screen")) name.trim() else "${name.trim()} screen"

    // well within ScreenServer.MAX_LINE, leaving room for the marks sent with them
    const val PUT_MOST = 96_000
    private const val BUSY = 3_000L
    private const val IDLE = 15_000L
    private val BACK_OFF = listOf(3_000L, 5_000L, 10_000L)
}
