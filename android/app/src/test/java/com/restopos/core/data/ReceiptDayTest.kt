package com.restopos.core.data

import com.restopos.core.data.ReceiptDay.Cooking
import com.restopos.core.data.ReceiptDay.Kind
import com.restopos.core.data.ReceiptDay.Status
import com.restopos.core.data.ReceiptDay.Window
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId

// The owner: "the default filter should be the current day, we should be able
// to search by customer no for that day".
class ReceiptDayTest {
    private val zone = ZoneId.of("Indian/Mauritius")
    private fun at(text: String) = LocalDateTime.parse(text).atZone(zone).toInstant().toEpochMilli()

    // ---- the day ----

    @Test fun `today is everything since the last closing`() {
        assertEquals(Window(900, Long.MAX_VALUE), ReceiptDay.window(listOf(900, 500), 0))
        // a till whose day was never closed: all it has
        assertEquals(Window(0, Long.MAX_VALUE), ReceiptDay.window(emptyList(), 0))
    }

    @Test fun `a day back is one closing back, and each receipt is in one day only`() {
        val closes = listOf(900L, 500L)
        assertEquals(Window(500, 900), ReceiptDay.window(closes, 1))
        assertEquals(Window(0, 500), ReceiptDay.window(closes, 2))
        assertNull(ReceiptDay.window(closes, 3))
        assertNull(ReceiptDay.window(closes, -1))
        // the window that holds a moment is the one its receipt is listed in
        for (t in listOf(1L, 500L, 501L, 900L, 901L)) {
            val w = ReceiptDay.window(closes, ReceiptDay.holding(closes, t))!!
            assertTrue("$t in $w", t > w.from && t <= w.to)
        }
    }

    @Test fun `a date finds the day traded on it, also one closed after midnight`() {
        val closes = listOf(at("2026-12-23T00:40:00"), at("2026-12-21T22:10:00"), at("2026-12-20T22:00:00"))
        assertEquals(0, ReceiptDay.backTo(closes, LocalDate.parse("2026-12-24"), zone))
        assertEquals(1, ReceiptDay.backTo(closes, LocalDate.parse("2026-12-22"), zone))
        assertEquals(2, ReceiptDay.backTo(closes, LocalDate.parse("2026-12-21"), zone))
        assertEquals(3, ReceiptDay.backTo(closes, LocalDate.parse("2026-12-20"), zone))
        assertEquals(LocalDate.parse("2026-12-22"), ReceiptDay.dateOf(closes[0], zone))
        assertEquals(LocalDate.parse("2026-12-21"), ReceiptDay.dateOf(closes[1], zone))
    }

    // ---- the search ----

    private fun found(q: String, no: String? = null, table: String? = null, number: String = "S1-T1-000123", words: List<String?> = emptyList()) =
        ReceiptDay.matches(q, no, table, number, words)

    @Test fun `a customer number is found with or without its zero or its letter`() {
        for (q in listOf("5", "05", " 05 ", "C-05", "c5", "C05")) assertTrue(q, found(q, no = "C-05"))
        assertTrue(found("5", no = "A-05"))
        assertFalse(found("A5", no = "C-05"))
    }

    @Test fun `1 is customer 01 and never 10 or 11`() {
        assertTrue(found("1", no = "C-01"))
        assertFalse(found("1", no = "C-10"))
        assertFalse(found("1", no = "C-11"))
        assertFalse(found("01", no = "C-10"))
        assertTrue(found("100", no = "C-100", number = "S1-T1-000007"))
    }

    @Test fun `a number is a customer's before it is a table's`() {
        assertTrue(ReceiptDay.isCustomer("4", "C-04"))
        assertFalse(ReceiptDay.isCustomer("4", null))
        assertFalse(ReceiptDay.isCustomer("4", "C-14"))
        assertFalse(ReceiptDay.isCustomer("", "C-04"))
        assertFalse(ReceiptDay.isCustomer("Priya", null))
    }

    @Test fun `a number is also a table's, and a receipt's from three digits`() {
        assertTrue(found("4", table = "4"))
        assertTrue(found("4", table = "T4"))
        assertFalse(found("4", table = "14"))
        // one or two digits are a customer or a table, not a piece of a receipt number
        assertFalse(found("12", no = "C-05"))
        assertTrue(found("123", no = "C-05"))
        assertTrue(found("000123"))
        assertTrue(found("t1-000123"))
    }

    @Test fun `words find who and where`() {
        assertTrue(found("pri", words = listOf("Priya", null)))
        assertTrue(found("terr", table = "Terrace 2"))
        assertFalse(found("zed", no = "C-05", table = "4", words = listOf("Priya")))
        assertTrue(found("", no = null))
    }

    // ---- status and filters ----

    @Test fun `some money back is part refunded, all of it is cancelled`() {
        assertEquals(Status.Paid, ReceiptDay.status(43_000, 0, 0))
        assertEquals(Status.Part, ReceiptDay.status(43_000, 5_000, 1))
        assertEquals(Status.Cancelled, ReceiptDay.status(43_000, 43_000, 2))
        // a receipt that came to nothing, given back
        assertEquals(Status.Cancelled, ReceiptDay.status(0, 0, 1))
        assertEquals(Status.Paid, ReceiptDay.status(0, 0, 0))
    }

    @Test fun `a delivery is with the takeaways, a table wins over all`() {
        assertEquals(Kind.Takeaway, ReceiptDay.kind("takeaway", false, "A-01"))
        assertEquals(Kind.Takeaway, ReceiptDay.kind("delivery", false, "D-01"))
        assertEquals(Kind.Quick, ReceiptDay.kind("counter", false, "C-01"))
        assertEquals(Kind.Table, ReceiptDay.kind("dine", false, null))
        assertEquals(Kind.Table, ReceiptDay.kind("counter", true, null))
        // its order type is gone from the back office
        assertEquals(Kind.Takeaway, ReceiptDay.kind(null, false, "A-01"))
        assertEquals(Kind.Quick, ReceiptDay.kind(null, false, null))
    }

    @Test fun `without the permission a person sees their own`() {
        assertTrue(ReceiptDay.sees(true, "ben", "Ben", "aisha", "Aisha"))
        assertTrue(ReceiptDay.sees(false, "ben", "Ben", "ben", "Aisha"))
        assertTrue(ReceiptDay.sees(false, "ben", "Ben", "aisha", "Ben"))
        assertFalse(ReceiptDay.sees(false, "ben", "Ben", "aisha", "Aisha"))
        // nobody known on either side is not a match
        assertFalse(ReceiptDay.sees(false, null, null, null, null))
    }

    // ---- the kitchen ----

    @Test fun `the kitchen is told while it may still be cooking`() {
        val now = 100 * 3_600_000L
        assertTrue(ReceiptDay.cooking(listOf(Cooking(now - 600_000, false)), now))
        assertTrue(ReceiptDay.cooking(listOf(Cooking(now - 600_000, true), Cooking(now - 600_000, false)), now))
        assertFalse(ReceiptDay.cooking(listOf(Cooking(now - 600_000, true)), now))
        assertFalse(ReceiptDay.cooking(listOf(Cooking(now - 3 * 3_600_000L, false)), now))
        assertFalse(ReceiptDay.cooking(listOf(Cooking(null, false)), now))
    }

    // ---- an edit: only the difference changes hands ----

    @Test fun `what is added alone is paid for alone`() {
        assertTrue(EditNote("order 05").says(30_000).contains("pays only for what is added"))
    }

    @Test fun `taken off and added is one difference, whichever way it goes`() {
        val e = EditNote("order 05", credit = 20_000, by = "Cash")
        assertTrue(e.says(0), e.says(0).startsWith("Rs 200.00 taken off order 05 (Cash) is still in the drawer"))
        assertTrue(e.says(30_000), e.says(30_000).startsWith("Take Rs 100.00 from the customer"))
        assertTrue(e.says(15_000), e.says(15_000).startsWith("Give the customer Rs 50.00 back"))
        assertTrue(e.says(20_000), e.says(20_000).startsWith("No money changes hands"))
    }

    // Rs 200 back in cash and Rs 300 on the card are two sums: the drawer
    // would be Rs 200 over if only Rs 100 were taken on the card.
    @Test fun `paid another way, the difference is not what changes hands`() {
        val e = EditNote("order 05", credit = 20_000, by = "Cash")
        for (due in listOf(30_000L, 15_000L, 20_000L)) {
            assertTrue(e.says(due), e.says(due).endsWith("Paid another way than Cash: take it all, and give the Rs 200.00 back."))
        }
    }

    // The owner: "Charge says Rs 45 when paid the same way; the books keep
    // refund and sale".
    private val edit = EditNote("order 03", credit = 19_500, by = "Cash", byId = "cash")

    @Test fun `paid the way it went back, only the difference is handed over`() {
        assertEquals(EditNote.Hand(4_500, 0, true), edit.hand(24_000, "cash", true))
        assertEquals(EditNote.Hand(0, 11_500, true), edit.hand(8_000, "cash", true))
        assertEquals(EditNote.Hand(0, 0, true), edit.hand(19_500, "cash", true))
    }

    @Test fun `paid another way, in parts, or with no type kept, it is all taken and all given back`() {
        val both = EditNote.Hand(24_000, 19_500, false)
        assertEquals(both, edit.hand(24_000, "card", true))
        assertEquals(both, edit.hand(24_000, "cash", false))
        assertEquals(both, edit.hand(24_000, null, true))
        assertEquals(both, edit.copy(byId = null).hand(24_000, null, true))
    }

    // a new order that comes to nothing has no payment to be another way
    @Test fun `with nothing to pay the credit is given back whatever is picked`() {
        assertEquals(EditNote.Hand(0, 19_500, true), edit.hand(0, "card", true))
    }

    @Test fun `with nothing taken off there is nothing to settle`() {
        assertEquals(EditNote.Hand(24_000, 0, false), EditNote("order 03").hand(24_000, "cash", true))
    }

    // What comes in less what goes out is the same sum whichever way it is
    // paid, and the server refuses a payment whose change is not what was
    // given less what it is for.
    @Test fun `the money and the books always agree`() {
        for (due in listOf(0L, 8_000L, 19_500L, 24_000L)) for (way in listOf("cash", "card")) for (whole in listOf(true, false)) {
            val h = edit.hand(due, way, whole)
            assertEquals("$due $way $whole", due - 19_500, h.take - h.back)
        }
        for ((due, got) in listOf(24_000L to 4_500L, 24_000L to 10_000L, 8_000L to 0L, 19_500L to 0L)) {
            val (given, change) = edit.counted(due, got)
            assertTrue(given >= due)
            assertEquals(given - due, change)
            assertEquals(got - edit.hand(due, "cash", true).take, change)
        }
    }

    @Test fun `the payment screen says what its key does`() {
        assertTrue(edit.atPay(24_000, "cash", true).endsWith("Take Rs 45.00."))
        assertTrue(edit.atPay(8_000, "cash", true).endsWith("Give Rs 115.00 back."))
        assertTrue(edit.atPay(19_500, "cash", true).endsWith("No money changes hands."))
        assertEquals("Take Rs 240.00, and give back by Cash the Rs 195.00 taken off order 03.", edit.atPay(24_000, "card", true))
        assertTrue(EditNote("order 03").atPay(24_000, "cash", true).contains("pays only for what is added"))
    }

    // written on the tablet by a till from before the type was kept
    @Test fun `an older note is still read`() {
        val old = kotlinx.serialization.json.Json.decodeFromString<EditNote>("""{"order":"order 03","credit":19500,"by":"Cash"}""")
        assertNull(old.byId)
    }

    // ---- what is left to make and hand over ----

    @Test fun `the board shows what is left of a line, and not one that is all given back`() {
        val line = com.restopos.core.database.TicketLineEntity(id = "l", tenant_id = "t", ticket_id = "o", item_id = null, name_snapshot = "Tea", qty = 3000, unit_price = 100, paid = true)
        val info = LineInfo(line, "", 600)
        assertEquals(3, info.less(0)!!.units)
        assertEquals(1 to 200L, info.less(2000)!!.let { it.units to it.amount })
        assertNull(info.less(3000))
    }

    // ---- an order paid in several bills, and two orders at one table ----

    private fun row(id: String, order: String, total: Long, bill: Int = 1, bills: Int = 1, status: ReceiptDay.Status = ReceiptDay.Status.Paid) =
        com.restopos.feature.receipts.DayRow(id, order, "T1-$id", 0, total, null, "Table 8", "8", ReceiptDay.Kind.Table, 0, status, null, null, bill, bills)

    @Test fun `a split check is one line with its bills, and another order at the table is its own`() {
        val g = com.restopos.feature.receipts.DayGroup.of(listOf(row("5", "b", 900), row("4", "a", 1370, 3, 3), row("3", "a", 580, 2, 3), row("2", "a", 590, 1, 3)))
        assertEquals(listOf(listOf("5"), listOf("4", "3", "2")), g.map { l -> l.rows.map { it.id } })
        assertEquals(2540L, g[1].total)
        assertEquals(ReceiptDay.Status.Paid, g[1].status)
        assertEquals(false, g[1].some)
    }

    @Test fun `one bill cancelled leaves the order part refunded, all of them cancel it`() {
        fun of(vararg s: ReceiptDay.Status) = com.restopos.feature.receipts.DayGroup(s.mapIndexed { i, x -> row("$i", "a", 100, i + 1, s.size, x) }).status
        assertEquals(ReceiptDay.Status.Part, of(ReceiptDay.Status.Paid, ReceiptDay.Status.Cancelled))
        assertEquals(ReceiptDay.Status.Cancelled, of(ReceiptDay.Status.Cancelled, ReceiptDay.Status.Cancelled))
    }

    @Test fun `orders at one table are counted by when they were first paid`() {
        val paid = listOf(Triple("t8", "late", 900L), Triple("t8", "early", 500L), Triple("t8", "early", 950L), Triple("t9", "only", 600L), Triple("t9", "only", 610L))
        assertEquals(mapOf("early" to 1, "late" to 2), ReceiptDay.visits(paid))
        assertEquals(listOf("1st", "2nd", "3rd", "4th", "11th", "12th", "21st", "22nd"), listOf(1, 2, 3, 4, 11, 12, 21, 22).map { ReceiptDay.nth(it) })
    }
}
