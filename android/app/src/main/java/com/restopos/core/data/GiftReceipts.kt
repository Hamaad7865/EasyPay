package com.restopos.core.data

import com.restopos.core.database.GiftReceiptEntity
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptLineEntity
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.security.SecureRandom
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

// A gift receipt: a sale's receipt without its prices, for whoever is given
// the goods to exchange them with. Each one printed has its own number, which
// is its barcode, and is kept (server 0167): what is on it, until when it can
// be exchanged, and what of it has come back. So the back office can list
// them, and cancel one that was lost or printed by mistake.
object GiftReceipts {
    const val REASON = "Exchange on a gift receipt"
    // the conditions printed when the shop has written none of its own
    const val NOTE = "No cash refund. Items must be unused, with their original tag."
    const val DAYS = 14

    // No letter or digit that is read as another (I and 1, O and 0), for when
    // the bars are torn and the number is typed. Short enough for 58 mm paper.
    private const val LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    private val CODE = Regex("^GR[$LETTERS]{8}$")
    private val random = SecureRandom()
    fun newCode(): String = "GR" + String(CharArray(8) { LETTERS[random.nextInt(LETTERS.length)] })

    // The code, if what was scanned is a gift receipt's. A scanner may send small letters for capitals.
    fun code(scanned: String): String? = scanned.trim().uppercase().takeIf { CODE.matches(it) }

    // One line of a slip: the order line it is, and how much of it is on the
    // slip and has come back, in thousandths.
    data class Line(val id: String, val name: String, val qty: Int, val back: Int = 0) { val left: Int get() = (qty - back).coerceAtLeast(0) }

    fun write(lines: List<Line>): String = buildJsonArray {
        lines.forEach { l -> add(buildJsonObject { put("line", l.id); put("name", l.name); put("qty", l.qty); put("back", l.back) }) }
    }.toString()

    fun read(lines: String): List<Line> = runCatching {
        Json.parseToJsonElement(lines).jsonArray.map { e ->
            val o = e.jsonObject
            Line(o["line"]?.jsonPrimitive?.contentOrNull ?: "", o["name"]?.jsonPrimitive?.contentOrNull ?: "Item", o["qty"]!!.jsonPrimitive.int, o["back"]?.jsonPrimitive?.int ?: 0)
        }
    }.getOrDefault(emptyList())

    // The slip once these came back on it (order line id to quantity; null: all
    // of it), as the server works it out: nothing left, and it is used up.
    fun after(slip: GiftReceiptEntity, back: Map<String, Int>?): GiftReceiptEntity {
        val lines = read(slip.lines).map { l -> l.copy(back = if (back == null) l.qty else minOf(l.qty, l.back + (back[l.id] ?: 0))) }
        return slip.copy(lines = write(lines), status = if (slip.status == "open" && lines.all { it.left == 0 }) "used" else slip.status)
    }

    // A gift receipt never gives money back: a shop that refunds holds it to an
    // exchange worth at least as much; the two other policies stand as they are.
    fun policy(returns: String): String = if (returns == "refund") "exchange" else returns

    // The last day a sale's goods can be exchanged on a gift receipt.
    fun lastDay(soldAt: Long, days: Int, zone: ZoneId = ZoneId.systemDefault()): LocalDate =
        Instant.ofEpochMilli(soldAt).atZone(zone).toLocalDate().plusDays(days.toLong())

    // Until when one can be given for a sale; null when it no longer can, or the shop gives none.
    fun until(soldAt: Long, settings: PosSettings, now: Long = System.currentTimeMillis(), zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
        if (!settings.retail || !settings.giftReceipts) null
        else lastDay(soldAt, settings.giftDays, zone).takeIf { !it.isBefore(Instant.ofEpochMilli(now).atZone(zone).toLocalDate()) }

    // Whether the date printed on a slip has passed: the day itself still counts.
    fun past(slip: GiftReceiptEntity, now: Long, zone: ZoneId = ZoneId.systemDefault()): Boolean =
        Instant.ofEpochMilli(now).atZone(zone).toLocalDate().isAfter(day(slip))
    fun day(slip: GiftReceiptEntity): LocalDate = LocalDate.parse(slip.valid_to)

    // Whether a line was sold below its price: on its own, or by a discount on
    // the whole sale. Points the customer paid with are no discount of the shop's.
    fun discounted(sale: ReceiptEntity, line: ReceiptLineEntity): Boolean =
        sale.discount_total - sale.points_used > 0 || (line.list_price ?: 0) > line.unit_price
}
