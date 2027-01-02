package com.restopos.core.data

import com.restopos.core.database.GiftReceiptEntity
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptLineEntity
import com.restopos.core.print.Docs
import com.restopos.core.print.EscPos
import com.restopos.core.print.GiftDoc
import com.restopos.core.print.GiftLine
import com.restopos.core.print.Paper
import com.restopos.core.print.Shop
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId

class GiftReceiptsTest {
    private val zone = ZoneId.of("Indian/Mauritius")
    private fun at(d: Int, h: Int, m: Int) = LocalDate.of(2027, 1, d).atTime(h, m).atZone(zone).toInstant().toEpochMilli()
    private val on = listOf(GiftReceipts.Line("a", "T-shirt, \"L\"", 3000), GiftReceipts.Line("b", "Cap", 1000))
    private val slip = GiftReceiptEntity("g", "t", "s", "d", "GR23456789", "r", "2027-01-15", GiftReceipts.write(on))

    @Test fun `every slip has a number of its own, and only that reads as one`() {
        val made = List(200) { GiftReceipts.newCode() }
        assertEquals(200, made.toSet().size)
        made.forEach { assertEquals(it, GiftReceipts.code(" ${it.lowercase()} ")) }
        listOf("S1-T1-000123", "S1-T1-R000012", "S1-T1-CN000012", "6091002492485", "GR2345678", "GR2345678O", "GREEN-SCARF", "").forEach { assertNull(it, GiftReceipts.code(it)) }
        // bars of two dots or more, on the narrow paper too, for any scanner
        assertTrue(EscPos.barcodeModule(made[0], 384)!! >= 2)
    }

    @Test fun `what comes back leaves the slip, until nothing is left on it`() {
        assertEquals(on, GiftReceipts.read(slip.lines))
        val one = GiftReceipts.after(slip, mapOf("a" to 1000, "elsewhere" to 1000))
        assertEquals("open", one.status)
        assertEquals(listOf(2000, 1000), GiftReceipts.read(one.lines).map { it.left })
        val all = GiftReceipts.after(one, mapOf("a" to 2000, "b" to 1000))
        assertEquals("used" to listOf(0, 0), all.status to GiftReceipts.read(all.lines).map { it.left })
        assertEquals("used", GiftReceipts.after(slip, null).status)
        assertEquals("void", GiftReceipts.after(slip.copy(status = "void"), null).status)
        // as the server sends it
        assertEquals(listOf(GiftReceipts.Line("a", "Cap", 2000, 1000)), GiftReceipts.read("""[{"qty": 2000, "back": 1000, "line": "a", "name": "Cap"}]"""))
        assertEquals(emptyList<GiftReceipts.Line>(), GiftReceipts.read("nothing"))
    }

    @Test fun `no cash back, and the last day counts to its end`() {
        assertEquals(listOf("exchange", "credit", "exchange"), listOf("refund", "credit", "exchange").map(GiftReceipts::policy))
        assertEquals(LocalDate.of(2027, 1, 15), GiftReceipts.lastDay(at(1, 23, 30), 14, zone))
        assertFalse(GiftReceipts.past(slip, at(15, 23, 59), zone))
        assertTrue(GiftReceipts.past(slip, at(16, 0, 1), zone))
    }

    @Test fun `the shop's settings say whether one is given, and until when`() {
        val shop = PosSettings.parse("""{"businessType":"retail"}""")
        assertEquals(listOf(true, 14, GiftReceipts.NOTE, true), listOf(shop.giftReceipts, shop.giftDays, shop.giftNote, shop.giftDiscounted))
        assertEquals(LocalDate.of(2027, 1, 15), GiftReceipts.until(at(1, 10, 0), shop, at(15, 20, 0), zone))
        assertNull(GiftReceipts.until(at(1, 10, 0), shop, at(16, 8, 0), zone))
        val own = PosSettings.parse("""{"businessType":"retail","giftReceipts":"off","giftDays":30,"giftNote":"","giftDiscounted":"no"}""")
        assertEquals(listOf(false, 30, "", false), listOf(own.giftReceipts, own.giftDays, own.giftNote, own.giftDiscounted))
        assertNull(GiftReceipts.until(at(1, 10, 0), own, at(1, 11, 0), zone))
        assertNull("a restaurant", GiftReceipts.until(at(1, 10, 0), PosSettings.parse("{}"), at(1, 11, 0), zone))
    }

    @Test fun `goods sold below their price, and points that are no discount`() {
        fun sale(discount: Long, points: Long = 0) = ReceiptEntity("r", "t", "s", "d", "k", "n", subtotal = 1000, discount_total = discount, tax_total = 0, total = 1000 - discount, device_time = 0, points_used = points)
        fun line(list: Long?) = ReceiptLineEntity("l", "t", "r", "Cap", 1000, 1000, "a", list_price = list)
        assertFalse(GiftReceipts.discounted(sale(0), line(null)))
        assertFalse("a price put up", GiftReceipts.discounted(sale(0), line(900)))
        assertTrue(GiftReceipts.discounted(sale(0), line(1200)))
        assertTrue(GiftReceipts.discounted(sale(100), line(null)))
        assertFalse(GiftReceipts.discounted(sale(100, points = 100), line(null)))
    }

    @Test fun `the slip has the goods, the shop's conditions and no amount`() {
        listOf(48, 32).forEach { columns ->
            val doc = GiftDoc("S1-T1-000123", slip.code, 0, LocalDate.of(2027, 1, 15), listOf(GiftLine(2000, "T-shirt, L / White")), "No cash refund.\n\nOpen 9 to 5.")
            val look = Docs.giftPage(doc, Shop(name = "Shop", bars = true), Paper(columns = columns)).look().joinToString("\n")
            listOf("GIFT RECEIPT", "15/01/2027", "2 x T-shirt, L / White", "Bring this receipt to exchange.", "Open 9 to 5.", "S1-T1-000123", slip.code).forEach { assertTrue("$it is not in:\n$look", it in look) }
            assertFalse(look, "Rs" in look)
            assertTrue(look.lines().all { it.length <= columns })
        }
    }
}
