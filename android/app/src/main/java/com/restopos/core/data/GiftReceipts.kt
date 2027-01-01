package com.restopos.core.data

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

// A gift receipt: a sale's receipt without its prices, for whoever is given
// the goods to exchange them with. Nothing is recorded for one. It is the
// sale's own number, marked as a gift, and which of its lines are on the slip,
// all in the barcode; so any till that knows the sale can exchange from it,
// and what was already brought back is known from the sale itself.
//
//   S1-T1-000123G      everything on the receipt
//   S1-T1-000123G0Z2   the second line all of it, two of the third
//   S1-T1-000123G-     some of it, but the paper has no room to say which
//
// One character a line, in the order of the order lines' ids: the ids are
// made in time order on the till that sold, and are the same on every till.
object GiftReceipts {
    const val REASON = "Exchange on a gift receipt"
    private const val DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUV"
    private const val ALL = 'Z'
    private const val UNSAID = "-"
    private val CODE = Regex("^(.+-\\d+)G([0-9A-VZ]*|-)$")

    // number: the sale's receipt; picks: what is on the slip, as coded
    data class Code(val number: String, val picks: String)
    data class Sold(val id: String, val qty: Int)

    // A scanner may send small letters for capitals.
    fun parse(scanned: String): Code? = CODE.find(scanned.trim().uppercase())?.let { Code(it.groupValues[1], it.groupValues[2]) }

    // picks: order line id to quantity, in thousandths; null: the whole receipt.
    // fits: whether the paper prints a code in bars a scanner reads well.
    fun code(number: String, lines: List<Sold>, picks: Map<String, Int>?, fits: (String) -> Boolean = { true }): String {
        val whole = number + "G"
        if (picks == null || lines.all { (picks[it.id] ?: 0) >= it.qty }) return whole
        val said = lines.sortedBy { it.id }.map { l ->
            val q = picks[l.id] ?: 0
            when {
                q >= l.qty -> ALL
                q % 1000 == 0 && q / 1000 < DIGITS.length -> DIGITS[q / 1000]
                else -> return whole + UNSAID
            }
        }.joinToString("").trimEnd('0')
        return (whole + said).takeIf(fits) ?: (whole + UNSAID)
    }

    // What of the sale the slip is for, line id to quantity. Null when the slip
    // could not say, or does not match the sale: the cashier picks by hand.
    fun picks(code: Code, lines: List<Sold>): Map<String, Int>? {
        if (code.picks.isEmpty()) return lines.associate { it.id to it.qty }
        if (code.picks == UNSAID || code.picks.length > lines.size) return null
        return lines.sortedBy { it.id }.zip(code.picks.toList()).mapNotNull { (l, c) ->
            val q = if (c == ALL) l.qty else minOf(DIGITS.indexOf(c) * 1000, l.qty)
            if (q > 0) l.id to q else null
        }.toMap()
    }

    // A gift receipt never gives money back: a shop that refunds holds it to an
    // exchange worth at least as much; the two other policies stand as they are.
    fun policy(returns: String): String = if (returns == "refund") "exchange" else returns

    // The last day it can be exchanged without asking anyone; null where every
    // return has to be allowed (a window of 0), and no gift receipt is offered.
    fun lastDay(soldAt: Long, days: Int, zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
        if (days <= 0) null else Instant.ofEpochMilli(soldAt).atZone(zone).toLocalDate().plusDays(days.toLong())
}
