package com.restopos.core.data

import com.restopos.core.database.HeldNote
import com.restopos.core.print.CreditDoc
import com.restopos.core.print.CreditLine
import com.restopos.core.print.CreditNoteDoc
import com.restopos.core.print.Docs
import com.restopos.core.print.Paper
import com.restopos.core.print.Shop
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

// Who has credit to spend, as the till lists them, and the two slips it prints of it.
class CreditBookTest {
    private val day = LocalDate.parse("2027-01-02")
    private fun note(no: String, left: Long, who: String, ends: String? = null, at: Long = 0, name: String? = who, phone: String? = null) =
        HeldNote("id-$no", "SP1-T1-CN$no", left, left, ends, at, who, name, phone)
    private val all = CreditBook.holders(listOf(
        note("000001", 5000, "ravi", phone = "+230 5777 1234"),
        note("000002", 10000, "anjali", at = 2), note("000003", 2500, "anjali", "2027-03-01", at = 3), note("000004", 1000, "anjali", "2027-01-20", at = 4),
    ))

    @Test
    fun `the most credit first, and a customer's note that ends first before the others`() {
        assertEquals(listOf("anjali" to 13500L, "ravi" to 5000L), all.map { it.customerId to it.credit })
        assertEquals(listOf("000004", "000003", "000002"), all[0].notes.map { it.number.takeLast(6) })
        assertEquals("2027-01-20", all[0].ends)
        assertEquals(null, all[1].ends)
    }

    @Test
    fun `found by name, phone or a note's number`() {
        fun who(q: String) = CreditBook.find(all, q).map { it.customerId }
        assertEquals(listOf("anjali", "ravi"), who("  "))
        assertEquals(listOf("anjali"), who("ANJ"))
        assertEquals(listOf("ravi"), who("57771"))
        assertEquals(listOf("ravi"), who("5777 12"))
        assertEquals(listOf("anjali"), who("cn000003"))
        assertEquals(emptyList<String>(), who("SP1-T1-CN000009"))
    }

    @Test
    fun `a note's last day in words`() {
        fun say(ymd: String?) = CreditBook.lastDay(ymd, day)
        assertEquals("Does not expire", say(null))
        assertEquals("Today is its last day", say("2027-01-02"))
        assertEquals("Valid to tomorrow", say("2027-01-03"))
        assertEquals("Valid to 20 Jan 2027 · 18 days left", say("2027-01-20"))
        assertEquals("Valid to 2 Feb 2027", say("2027-02-02"))
        assertEquals("Expired on 1 Jan 2027", say("2027-01-01"))
        assertTrue(CreditBook.endsSoon("2027-02-01", day) && !CreditBook.endsSoon("2027-02-02", day) && !CreditBook.endsSoon("2027-01-01", day) && !CreditBook.endsSoon(null, day))
    }

    private fun words(b: ByteArray) = String(b, Charsets.ISO_8859_1)
    private val shop = Shop("Papeterie Belair", "", "", "", "", "")

    @Test
    fun `a slip printed again says what is left on it, a first one only its value`() {
        val d = CreditNoteDoc("SP1-T1-CN000002", 20000, null, "Anjali", "SP1-T1-000009", 0, "Aisha")
        val first = words(Docs.creditNote(d, shop, Paper(48), 2))
        assertTrue(first, "VALUE" in first && "From exchange of" in first && "LEFT ON IT" !in first && "Printed again" !in first)
        val again = words(Docs.creditNote(d.copy(fromReceipt = "", left = 7500, again = 1), shop, Paper(48), 2))
        assertTrue(again, "LEFT ON IT" in again && "75.00" in again && "Issued for" in again && "200.00" in again && "Printed again" in again)
        assertFalse("nothing is said of where it came from when that is not known", "From exchange of" in again)
    }

    @Test
    fun `all a customer has to spend, on one slip that is no note`() {
        val p = words(Docs.credit(CreditDoc("Anjali", "5777 1234", 0, "Aisha", listOf(CreditLine("SP1-T1-CN000002", 7500, "2027-01-20"), CreditLine("SP1-T1-CN000003", 2500, null))), shop, Paper(48), 2))
        listOf("YOUR CREDIT", "Anjali", "SP1-T1-CN000002", "Valid to 20 January 2027", "Does not expire", "TO SPEND", "Rs 100.00", "not a credit note").forEach { assertTrue("$it is not on $p", it in p) }
    }
}
