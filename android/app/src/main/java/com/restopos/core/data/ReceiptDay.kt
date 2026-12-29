package com.restopos.core.data

import com.restopos.core.common.Money
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

// The rules of a restaurant's Receipts screen (the owner, 2026-12-24): which
// receipts a day holds, what the search finds, what a receipt's status is,
// who sees which, and what changing one that is paid comes to. Nothing here
// reads or writes: the screen and OrderOps ask it.
object ReceiptDay {
    // A period of the till, `from` not in it and `to` in it, as everywhere (CashOps.period).
    data class Window(val from: Long, val to: Long)

    // The day `back` days ago, 0 being today: everything since this till's
    // last closing. A day is from one closing to the next and not from
    // midnight to midnight, because the customer numbers start again at 01
    // when a day is closed: on a calendar day a late evening would hold two
    // customers 05. closes: when each day was closed, the newest first. Null:
    // there is no day that far back.
    fun window(closes: List<Long>, back: Int): Window? = when {
        back < 0 || back > closes.size -> null
        back == 0 -> Window(closes.firstOrNull() ?: 0L, Long.MAX_VALUE)
        else -> Window(closes.getOrNull(back) ?: 0L, closes[back - 1])
    }

    // How many days back the one traded on a date is: the first closed after
    // five that morning (a night's service closed at one in the morning is the
    // evening's). A date after the last closing is today.
    fun backTo(closes: List<Long>, date: LocalDate, zone: ZoneId = ZoneId.systemDefault()): Int {
        val morning = date.atTime(5, 0).atZone(zone).toInstant().toEpochMilli()
        return closes.count { it > morning }
    }

    // how many days back the one that holds a moment is
    fun holding(closes: List<Long>, at: Long): Int = closes.count { it >= at }

    // the date a closed day is called by, from when it was closed
    fun dateOf(closedAt: Long, zone: ZoneId = ZoneId.systemDefault()): LocalDate = Instant.ofEpochMilli(closedAt).atZone(zone).minusHours(5).toLocalDate()

    enum class Status { Paid, Part, Cancelled }

    // back: what was given back of it, in how many refunds
    fun status(total: Long, back: Long, refunds: Int): Status = when {
        refunds == 0 -> Status.Paid
        back >= total -> Status.Cancelled
        else -> Status.Part
    }

    enum class Kind { Takeaway, Quick, Table }

    // Which filter an order comes under. A delivery is with the takeaways. A
    // receipt whose order type is gone is told by its number's letter.
    fun kind(dining: String?, table: Boolean, orderNo: String?): Kind = when {
        table || dining == "dine" -> Kind.Table
        dining == "takeaway" || dining == "delivery" -> Kind.Takeaway
        dining == null && (orderNo?.startsWith("A-") == true || orderNo?.startsWith("D-") == true) -> Kind.Takeaway
        else -> Kind.Quick
    }

    // Which order of the day each was at its table, by when it was first paid.
    // paid: table, order, when, for every receipt. A table with one order only
    // is left out: there is nothing to tell it from.
    fun visits(paid: List<Triple<String, String, Long>>): Map<String, Int> =
        paid.groupBy { it.first }.values.flatMap { at ->
            val orders = at.groupBy { it.second }.mapValues { (_, l) -> l.minOf { it.third } }.toList().sortedBy { it.second }
            if (orders.size < 2) emptyList() else orders.mapIndexed { i, (order, _) -> order to i + 1 }
        }.toMap()

    fun nth(n: Int): String = n.toString() + when {
        n % 100 in 11..13 -> "th"
        n % 10 == 1 -> "st"
        n % 10 == 2 -> "nd"
        n % 10 == 3 -> "rd"
        else -> "th"
    }

    private val CODE = Regex("([A-Za-z])-?(\\d+)")

    // Whether a receipt is what was typed. A number is a customer's or a
    // table's, and is compared as a number: 5 and 05 are customer 05, and 1 is
    // never 10. From three digits it is also looked for in the receipt's own
    // number. Anything else is looked for in the words.
    fun matches(typed: String, orderNo: String?, table: String?, number: String, words: List<String?>): Boolean {
        val q = typed.trim()
        if (q.isEmpty()) return true
        val no = CustomerNumber.digits(orderNo)?.toIntOrNull()
        if (q.all(Char::isDigit)) {
            val n = q.toIntOrNull() ?: return number.contains(q)
            return n == no || (table != null && n == table.filter(Char::isDigit).toIntOrNull()) || (q.length >= 3 && number.contains(q))
        }
        CODE.matchEntire(q)?.let { m ->
            if (no != null && no == m.groupValues[2].toIntOrNull() && orderNo!!.startsWith(m.groupValues[1], ignoreCase = true)) return true
        }
        return number.contains(q, ignoreCase = true) || (words + table).any { it?.contains(q, ignoreCase = true) == true }
    }

    // A number typed is first of all a customer's: theirs is listed before a
    // table of the same number.
    fun isCustomer(typed: String, orderNo: String?): Boolean = typed.trim().toIntOrNull()?.let { it == CustomerNumber.digits(orderNo)?.toIntOrNull() } ?: false

    // Without "See all receipts" a person sees the orders they opened and the
    // ones they took the payment of (the receipt names its cashier).
    fun sees(all: Boolean, me: String?, myName: String?, openedBy: String?, cashier: String?): Boolean =
        all || (me != null && openedBy == me) || (myName != null && cashier == myName)

    // A line of an order as the kitchen has it: when it was sent (null: never)
    // and whether it is done or at the pass.
    data class Cooking(val sentAt: Long?, val done: Boolean)

    // Whether the kitchen may still be making something of it, so that telling
    // it to stop is offered switched on. A restaurant with no kitchen screen
    // never says a dish is done: past two hours it is taken as eaten.
    fun cooking(lines: List<Cooking>, now: Long): Boolean = lines.any { it.sentAt != null && !it.done && now - it.sentAt < 2 * 3_600_000L }
}

// An order that was paid is being changed: what is added goes on a new order
// (the first one is paid), which carries on the customer's number, name and
// table. credit: what was taken off and is still in the drawer, by the
// payment type it goes back in (by its name, byId its id).
@Serializable
data class EditNote(
    val order: String, // how the first order is said: "order 05", "Table 4"
    val no: String? = null, // the customer number to carry on (C-05); null takes a new one
    val customer: String? = null, val name: String? = null, val phone: String? = null, val address: String? = null,
    val credit: Long = 0, val by: String? = null, val byId: String? = null,
) {
    // What passes between the customer and the till when the new order is paid:
    // what they hand over, what is given back, and whether that is one
    // difference (net) or two sums.
    data class Hand(val take: Long, val back: Long, val net: Boolean)

    // due: what the new order comes to; typeId: how it is paid; whole: in one
    // payment. The books hold the refund and the sale in full either way.
    fun hand(due: Long, typeId: String?, whole: Boolean): Hand {
        val net = credit > 0 && whole && (due == 0L || (byId != null && byId == typeId))
        return if (net) Hand((due - credit).coerceAtLeast(0), (credit - due).coerceAtLeast(0), true) else Hand(due, credit, false)
    }

    // A net payment in cash as it is recorded: what was given with what was
    // still in the drawer, and the change. got: the notes handed over.
    fun counted(due: Long, got: Long): Pair<Long, Long> = if (due > credit) (got + credit) to (got + credit - due) else due to 0L

    // What the payment screen says, for the payment as it is set there.
    fun atPay(due: Long, typeId: String?, whole: Boolean): String {
        if (credit <= 0) return says(due)
        val h = hand(due, typeId, whole)
        val from = "${Money.format(credit)} taken off $order"
        return when {
            !h.net -> "Take ${Money.format(h.take)}, and give back${by?.let { " by $it" } ?: ""} the $from."
            h.take > 0 -> "The $from pays part of this. Take ${Money.format(h.take)}."
            h.back > 0 -> "The $from is more than what is added. Give ${Money.format(h.back)} back."
            else -> "The $from pays for this exactly. No money changes hands."
        }
    }

    // What the till says over the new order while it is made and paid. due:
    // what the new order comes to so far. The difference is only the
    // difference when both go the same way: added items paid by card and money
    // back in cash are two sums, or the drawer would be short.
    fun says(due: Long): String {
        if (credit <= 0) return "Added to $order, which is paid. The customer pays only for what is added here."
        val from = "${Money.format(credit)} taken off $order" + (by?.let { " ($it)" } ?: "")
        val other = by?.let { " Paid another way than $it: take it all, and give the ${Money.format(credit)} back." } ?: ""
        return when {
            due == 0L -> "$from is still in the drawer. Add what the customer takes instead, or give it back."
            due > credit -> "Take ${Money.format(due - credit)} from the customer: ${Money.format(due)} for what is added, less $from.$other"
            due < credit -> "Give the customer ${Money.format(credit - due)} back: $from, less ${Money.format(due)} for what is added.$other"
            else -> "No money changes hands: what is added comes to the $from.$other"
        }
    }
}
