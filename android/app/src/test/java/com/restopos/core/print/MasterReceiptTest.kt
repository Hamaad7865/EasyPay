package com.restopos.core.print

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The master receipt of a split check: everything on the order and every
// payment, on a paper that cannot pass for one more receipt.
class MasterReceiptTest {
    private fun beer(n: Int, seat: Int? = null) = DocLine(n * 1000, "Phoenix", n * 10000L, unit = 10000, seat = seat)
    private fun vat(amount: Long) = DocTax("VAT", 1500, amount, true)
    private val one = ReceiptDoc(
        number = "T2-1", time = 1000, order = "Table 8", covers = 3, lines = listOf(beer(1, seat = 1), DocLine(1000, "Magret", 72000, unit = 72000)),
        subtotal = 82000, discounts = listOf(DocAmount("10% off", 8200)), taxes = listOf(vat(9626)), total = 73800,
        payments = listOf(DocPayment("Cash", 73800, tendered = 100000, change = 26200)),
    )
    private val two = ReceiptDoc(
        number = "T2-2", time = 2000, order = "Table 8", covers = 3, lines = listOf(beer(2, seat = 2)),
        subtotal = 20000, discounts = listOf(DocAmount("10% off", 2000)), taxes = listOf(vat(2348)), service = 500, rounding = -20, total = 18480,
        payments = listOf(DocPayment("Juice", 10000, reference = "J77"), DocPayment("Card", 8480)),
        fiscal = Fiscal.NotYet(false), pointsEarned = 100, owed = 5,
    )
    private val all = MasterReceipt.of(listOf(one, two))

    @Test fun `it adds the parts up`() {
        assertEquals(73800L + 18480, all.total)
        assertEquals(102000L, all.subtotal)
        assertEquals(listOf(DocAmount("10% off", 10200)), all.discounts)
        assertEquals(listOf(vat(11974)), all.taxes)
        assertEquals(500L, all.service)
        assertEquals(-20L, all.rounding)
        assertEquals(all.total, all.payments.sumOf { it.amount })
        assertEquals(2000L, all.time)
    }

    @Test fun `each payment names the receipt it was`() {
        assertEquals(listOf("Payment 1: Cash", "Payment 2: Juice", "Payment 2: Card"), all.payments.map { it.name })
        assertEquals(listOf("T2-1", "T2-2", "T2-2"), all.payments.map { it.reference })
    }

    @Test fun `a line divided between checks is one again`() {
        assertEquals(listOf("Phoenix" to 3000, "Magret" to 1000), all.lines.map { it.name to it.qty })
        assertEquals(30000L, all.lines.first().amount)
    }

    @Test fun `lines that differ stay apart`() {
        val egg = DocLine(1000, "Burger", 30000, addons = listOf(DocAddon("Egg", 1, 3000)), unit = 27000)
        val lines = MasterReceipt.of(listOf(one.copy(lines = listOf(egg, beer(1))), two.copy(lines = listOf(egg, beer(1).copy(note = "No ice"))))).lines
        assertEquals(4, lines.size)
    }

    @Test fun `it is not a receipt of its own`() {
        assertEquals("", all.number)
        assertNull(all.fiscal)
        assertNull(all.owed)
        val look = Docs.receiptLook(all, Shop("CafeTino", bars = true), Paper(48, 0, false), 2).map { it.trim() }
        assertTrue(look.containsAll(listOf("MASTER RECEIPT", "Summary of 2 receipts", "Not a fiscal receipt")))
        assertFalse(look.any { it.startsWith("No.") || it.contains("Fiscalised") })
        val outs = PaperWalk.receipt(Papers.RECEIPT_KINDS.getValue("barcode"), all, Shop("CafeTino", bars = true), 2, null)
        assertEquals(emptyList<Out>(), outs)
    }
}
