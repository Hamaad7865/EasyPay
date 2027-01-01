package com.restopos.core.data

import com.restopos.core.print.Docs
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
    private val n = "S1-T1-000123"
    private val sold = listOf(GiftReceipts.Sold("a", 3000), GiftReceipts.Sold("b", 1000), GiftReceipts.Sold("c", 750))
    private fun there(picks: Map<String, Int>?) = GiftReceipts.picks(GiftReceipts.parse(GiftReceipts.code(n, sold, picks))!!, sold)

    @Test fun `what is on the slip comes back out of its barcode`() {
        assertEquals("${n}G", GiftReceipts.code(n, sold, null))
        assertEquals("${n}G", GiftReceipts.code(n, sold, mapOf("a" to 3000, "b" to 1000, "c" to 750)))
        assertEquals("${n}G2", GiftReceipts.code(n, sold, mapOf("a" to 2000)))
        assertEquals("${n}G0ZZ", GiftReceipts.code(n, sold, mapOf("b" to 1000, "c" to 750)))
        listOf(mapOf("a" to 2000), mapOf("b" to 1000), mapOf("a" to 3000, "c" to 750)).forEach { assertEquals(it, there(it)) }
        assertEquals(mapOf("a" to 3000, "b" to 1000, "c" to 750), there(null))
    }

    @Test fun `the lines are told apart whatever order a till keeps them in`() {
        val code = GiftReceipts.code(n, sold.reversed(), mapOf("b" to 1000))
        assertEquals(mapOf("b" to 1000), GiftReceipts.picks(GiftReceipts.parse(code)!!, listOf(sold[1], sold[2], sold[0])))
    }

    @Test fun `a slip that cannot say what is on it leaves it to the cashier`() {
        assertEquals("${n}G-", GiftReceipts.code(n, sold, mapOf("b" to 1000)) { it.length <= 14 })
        assertNull(GiftReceipts.picks(GiftReceipts.parse("${n}G-")!!, sold))
        assertNull(GiftReceipts.picks(GiftReceipts.parse("${n}GZZZZZ")!!, sold)) // more lines than the sale has
        assertEquals("${n}G-", GiftReceipts.code(n, listOf(GiftReceipts.Sold("a", 50_000)), mapOf("a" to 40_000)))
    }

    @Test fun `only a gift receipt reads as one`() {
        assertEquals(GiftReceipts.Code(n, "0Z"), GiftReceipts.parse(" s1-t1-000123g0z "))
        listOf(n, "S1-T1-R000012", "S1-T1-CN000012", "6091002492485", "BAG-2", "").forEach { assertNull(it, GiftReceipts.parse(it)) }
    }

    @Test fun `no cash back, and the last day`() {
        assertEquals(listOf("exchange", "credit", "exchange"), listOf("refund", "credit", "exchange").map(GiftReceipts::policy))
        val zone = ZoneId.of("Indian/Mauritius")
        val at = LocalDate.of(2027, 1, 1).atTime(23, 30).atZone(zone).toInstant().toEpochMilli()
        assertEquals(LocalDate.of(2027, 1, 15), GiftReceipts.lastDay(at, 14, zone))
        assertNull(GiftReceipts.lastDay(at, 0, zone))
        // until the end of the day printed, nobody has to allow it
        assertFalse(ReturnRules.pastWindow(at, LocalDate.of(2027, 1, 15).atTime(23, 59).atZone(zone).toInstant().toEpochMilli(), 14))
    }

    @Test fun `the slip has the goods and no amount`() {
        listOf(48, 32).forEach { columns ->
            val look = Docs.giftPage(GiftDoc(n, "${n}G", 0, LocalDate.of(2027, 1, 15), listOf(GiftLine(2000, "T-shirt, L / White"))), Shop(name = "Shop", bars = true), Paper(columns = columns)).look().joinToString("\n")
            listOf("GIFT RECEIPT", "15/01/2027", "2 x T-shirt, L / White", "No cash refund", "${n}G").forEach { assertTrue("$it is not in:\n$look", it in look) }
            assertFalse(look, "Rs" in look)
            assertTrue(look.lines().all { it.length <= columns })
        }
        assertTrue(Docs.barsFit("${n}G", Paper(columns = 32)))
        assertFalse(Docs.barsFit("${n}G0ZZ", Paper(columns = 32)))
        assertTrue(Docs.barsFit("${n}G0ZZ", Paper(columns = 48)))
    }
}
