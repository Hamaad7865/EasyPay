package com.restopos.core.print

// The master receipt: one paper for an order that was paid in parts (a split
// check), with everything on it and every payment, printed when the last part
// is paid. It adds up the receipts already issued and is not one itself: it
// has no number, no bars to scan and no MRA code, and says so under its title,
// so the sale is never counted, refunded or fiscalised a second time.
object MasterReceipt {
    // bills: the order's receipts, first to last.
    fun of(bills: List<ReceiptDoc>): ReceiptDoc {
        val last = bills.last()
        return ReceiptDoc(
            kind = "master", parts = bills.size, time = last.time, order = last.order, dining = last.dining,
            cashier = last.cashier, waiter = last.waiter, covers = last.covers, customer = last.customer,
            note = bills.firstNotNullOfOrNull { it.note }, customerNo = bills.firstNotNullOfOrNull { it.customerNo },
            lines = together(bills.flatMap { it.lines }),
            subtotal = bills.sumOf { it.subtotal }, service = bills.sumOf { it.service }, rounding = bills.sumOf { it.rounding }, total = bills.sumOf { it.total },
            discounts = bills.flatMap { it.discounts }.groupBy { it.name }.map { (name, d) -> DocAmount(name, d.sumOf { it.amount }) },
            taxes = bills.flatMap { it.taxes }.groupBy { Triple(it.name, it.rateBp, it.included) }.values.map { t -> t.first().copy(amount = t.sumOf { it.amount }) },
            // what was handed over and the change are on each part's own receipt
            payments = bills.flatMapIndexed { i, b -> b.payments.map { DocPayment("Payment ${i + 1}: ${it.name}", it.amount, reference = b.number) } },
        )
    }

    // A line divided between checks is one line again: 1 beer and 1 beer are
    // 2 beers. Only lines the same in every word and price; one with an add-on
    // that has a price is never divided, and stays as it was rung up.
    private fun together(lines: List<DocLine>): List<DocLine> =
        lines.withIndex().groupBy { (i, l) -> if (l.unit == null || l.addons.any { it.price != 0L }) i else l.copy(qty = 0, amount = 0, was = null, seat = null, course = null) }
            .values.map { same ->
                val all = same.map { it.value }
                all.first().copy(
                    qty = all.sumOf { it.qty }, amount = all.sumOf { it.amount },
                    was = if (all.any { it.was != null }) all.sumOf { it.was ?: it.amount } else null,
                )
            }
}
