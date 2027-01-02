package com.restopos.feature.receipts

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.data.GiftReceipts
import com.restopos.core.data.OrderOps
import com.restopos.core.data.RefundLine
import com.restopos.core.data.ReturnRules
import com.restopos.core.database.GiftReceiptEntity
import com.restopos.core.ui.Pos
import com.restopos.core.ui.Toggle
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

// One line of a sale and how much of it is meant: taken down and up by the
// piece, or, sold by weight, all of it or none (the words say which).
@Composable
internal fun PickLine(l: RefundLine, q: Int, max: Int, taken: String, left: String, set: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(l.name, Modifier.weight(1f), color = if (q > 0) Pos.Text else Pos.Text3, fontSize = 14.sp, maxLines = 1)
        if (l.whole) {
            OutlinedButton(onClick = { set((q - 1000).coerceAtLeast(0)) }, enabled = q > 0) { Text("−") }
            Text("${q / 1000} of ${max / 1000}", color = Pos.Text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            OutlinedButton(onClick = { set((q + 1000).coerceAtMost(max)) }, enabled = q < max) { Text("+") }
        } else {
            OutlinedButton(onClick = { set(if (q > 0) 0 else max) }) { Text(if (q > 0) taken else left) }
        }
    }
}

// Whether what comes back goes on the shelf again.
@Composable
internal fun RestockRow(restock: Boolean, set: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().padding(top = 10.dp).clickable { set(!restock) }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text("Put back into stock", color = Pos.Text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            Text(
                if (restock) "What comes back goes on the shelf again." else "Faulty: it is not put back. It is written off as damaged, so the loss shows on the stock reports.",
                color = if (restock) Pos.Text2 else Pos.Warn, fontSize = 13.sp,
            )
        }
        Toggle(restock)
    }
}

private fun day(d: LocalDate): String = d.format(DateTimeFormatter.ofPattern("d MMMM yyyy", Locale.UK))

// Which of a sale's goods go on a gift receipt. Two gifts bought together get
// a slip each: this is opened once for each of them.
// onPrint: the picks, null for all of it.
@Composable
fun GiftPrintDialog(g: OrderOps.Giftable, onPrint: (Map<String, Int>?) -> Unit, onDismiss: () -> Unit) {
    val some = g.lines?.filter { it.left > 0 }
    var picks by remember { mutableStateOf<Map<String, Int>>(some?.associate { it.id to it.left } ?: emptyMap()) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Gift receipt") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (!g.none) Text(
                    "No prices are printed. It can be exchanged until ${day(g.until)}." +
                        if (some == null) " Everything on the receipt is on it." else if (some.size > 1 || some.any { it.left > 1000 }) " Take off what is not part of this gift." else "",
                    Modifier.padding(bottom = 8.dp), color = Pos.Text2, fontSize = 13.sp,
                )
                if (!g.none) some?.forEach { l -> PickLine(l, picks[l.id] ?: 0, l.left, "On it", "Left out") { picks = picks + (l.id to it) } }
                if (g.leftOut.isNotEmpty()) Text(
                    (if (g.none) "This shop gives no gift receipt for goods sold at a discount: " else "Not on it, sold at a discount: ") + g.leftOut.joinToString(", ") + ".",
                    Modifier.padding(top = 8.dp), color = Pos.Warn, fontSize = 13.sp,
                ) else if (g.none) Text("Everything on this receipt has already come back.", color = Pos.Warn, fontSize = 14.sp)
            }
        },
        confirmButton = {
            if (!g.none) Button(enabled = some == null || picks.values.any { it > 0 }, onClick = { onPrint(if (some == null) null else picks.filterValues { it > 0 }) }) { Text("Print gift receipt") }
        },
        dismissButton = { OutlinedButton(onClick = onDismiss) { Text(if (g.none) "Close" else "Cancel") } },
    )
}

// A gift receipt that was scanned: what is on the slip, ready to be exchanged.
// Whoever brings it is not who paid, so nothing here says what was paid, how,
// or what else was bought, and no money goes back.
@Composable
internal fun GiftDetail(d: ReceiptDetail, slip: GiftReceiptEntity, busy: Boolean, vm: ReceiptsViewModel) {
    val r = d.receipt
    val on = remember(d) { GiftReceipts.read(slip.lines).associateBy { it.id } }
    // what can still come back of what is on it: some may have come back on the sale's own receipt
    val lines = remember(d) { d.lines?.filter { it.left > 0 && (on[it.id]?.left ?: 0) > 0 } }
    fun most(l: RefundLine) = minOf(l.left, on[l.id]?.left ?: 0)
    var picks by remember(d) { mutableStateOf<Map<String, Int>>(lines.orEmpty().associate { it.id to most(it) }) }
    var restock by remember { mutableStateOf(true) }
    val void = slip.status == "void"
    val can = !void && d.canRefund && slip.status == "open" && (lines == null || lines.isNotEmpty())
    AlertDialog(
        onDismissRequest = { vm.show(null) },
        title = { Text("Gift receipt ${slip.code}") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("From receipt ${r.number} · Last exchange date ${day(GiftReceipts.day(slip))}", Modifier.padding(bottom = 8.dp), color = Pos.Text2, fontSize = 13.sp)
                if (void) Text("This gift receipt was cancelled" + (slip.void_reason?.takeIf { it.isNotBlank() }?.let { ": $it" } ?: "") + ". Nothing can be exchanged on it.", color = Pos.Warn, fontSize = 14.sp)
                else if (!can) Text("Everything on this gift receipt has already come back.", color = Pos.Warn, fontSize = 14.sp)
                else {
                    if (remember { GiftReceipts.past(slip, System.currentTimeMillis()) }) Text("Its last exchange date has passed. Someone allowed to refund must approve.", Modifier.padding(bottom = 8.dp), color = Pos.Warn, fontSize = 13.sp)
                    Text(if (lines == null) "Everything on it comes back." else "What comes back. Take off what the customer keeps.", Modifier.padding(bottom = 6.dp), color = Pos.Text2, fontSize = 13.sp)
                    lines?.forEach { l ->
                        PickLine(l, picks[l.id] ?: 0, most(l), "Comes back", "Kept") { picks = picks + (l.id to it) }
                        val swaps = d.swaps[l.id].orEmpty()
                        if ((picks[l.id] ?: 0) > 0 && swaps.isNotEmpty()) SwapRow(swaps, busy) { v -> vm.swap(r.id, GiftReceipts.REASON, picks.filterValues { it > 0 }, restock, l.itemId!!, v.id, gift = slip.id) }
                    }
                    RestockRow(restock) { restock = it }
                    Text("You ring up what the customer takes instead next. A gift receipt gives no cash back.", Modifier.padding(top = 10.dp), color = Pos.Text3, fontSize = 12.sp)
                }
            }
        },
        confirmButton = {
            if (can) Button(
                enabled = !busy && (lines == null || picks.values.any { it > 0 }),
                onClick = { vm.exchange(r.id, GiftReceipts.REASON, if (lines == null) null else picks.filterValues { it > 0 }, restock, gift = slip.id) },
            ) { Text("Exchange") }
        },
        dismissButton = { OutlinedButton(onClick = { vm.show(null) }) { Text("Close") } },
    )
}

// The swap keys (0109): another size or colour of the same product, one tap onto the sale.
@Composable
internal fun SwapRow(swaps: List<ReturnRules.Variant>, busy: Boolean, onPick: (ReturnRules.Variant) -> Unit) {
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(start = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Take instead:", color = Pos.Text3, fontSize = 12.sp)
        swaps.forEach { v -> OutlinedButton(enabled = !busy, onClick = { onPick(v) }) { Text(v.label, fontSize = 13.sp) } }
    }
}
