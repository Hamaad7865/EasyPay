package com.restopos.feature.receipts

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.common.Money
import com.restopos.core.data.ReceiptDay
import com.restopos.core.database.PaymentTypeEntity
import com.restopos.core.print.Docs
import com.restopos.core.ui.Caps
import com.restopos.core.ui.Chip
import com.restopos.core.ui.Field
import com.restopos.core.ui.Gap
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.L
import com.restopos.core.ui.Seg
import com.restopos.core.ui.SegOption
import com.restopos.core.ui.Sheet
import com.restopos.core.ui.SheetHead
import com.restopos.core.ui.Stepper
import com.restopos.core.ui.T
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.Toggle
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import com.restopos.core.ui.panel
import com.restopos.feature.pay.share
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.TextStyle
import java.util.Locale

private enum class Asking { Cancel, Edit, Payment, Send, Date }

// A restaurant's receipts, a day at a time (docs/superpowers/specs/
// 2026-12-24-till-receipts-tab-design.md). It opens on today with the
// customer number to type first; the receipt it finds is open beside the list
// with everything that can be done to it.
// papers: the receipt dialog the rest of the till uses, for the paper itself.
// onOrder: the order screen, where Same again and what is added go on.
@Composable
fun DayReceiptsScreen(vm: DayReceiptsViewModel, papers: ReceiptsViewModel, onOrder: () -> Unit) {
    val ui by vm.ui.collectAsState()
    val rows by vm.shown.collectAsState()
    val open by vm.open.collectAsState()
    val q by vm.query.collectAsState()
    val filter by vm.filter.collectAsState()
    var asking by remember { mutableStateOf<Asking?>(null) }
    LaunchedEffect(Unit) { vm.load() }
    // The newest is always in sight: a search let go of, another day or a new
    // receipt starts the list at its top (it would keep the row it was on).
    val list = rememberLazyListState()
    LaunchedEffect(rows.firstOrNull()?.id, rows.size) { list.scrollToItem(0) }
    // The orders paid in several bills that are opened to them. The one the
    // panel shows a bill of opens by itself, so it is seen whose bill it is.
    val groups = remember(rows) { DayGroup.of(rows) }
    var unfolded by remember { mutableStateOf(setOf<String>()) }
    LaunchedEffect(open?.row?.ticketId) { open?.row?.let { if (it.bills > 1) unfolded = unfolded + it.ticketId } }

    Row(Modifier.fillMaxSize().padding(14.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Field(
                    q, { vm.query.value = it.take(40) }, "Customer no., table or receipt", Modifier.weight(1f), height = 48.dp, bg = V.Panel, size = 16.sp,
                    leading = { VIcon(VI.Search, 19.dp, V.Text3) },
                )
                if (q.isNotEmpty()) IconKey(VI.Close, 48.dp) { vm.query.value = "" }
                // the day: one closing back or forward, or a date
                Row(Modifier.clip(RoundedCornerShape(12.dp)).background(V.Panel).padding(3.dp), verticalAlignment = Alignment.CenterVertically) {
                    Step(VI.Back, !ui.oldest) { vm.step(1) }
                    Row(
                        Modifier.height(42.dp).clip(RoundedCornerShape(9.dp)).clickable { asking = Asking.Date }.padding(horizontal = 10.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        VIcon(VI.Calendar, 17.dp, V.Text2)
                        T(ui.label, 15.sp, 700)
                    }
                    Step(VI.Chevron, ui.back > 0) { vm.step(-1) }
                }
            }
            Box(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                Seg(
                    listOf("all" to "All", ReceiptDay.Kind.Takeaway.name to L.takeaway, ReceiptDay.Kind.Quick.name to L.quick, ReceiptDay.Kind.Table.name to "Table", "back" to "Refunded or cancelled")
                        .map { (id, label) -> SegOption(label, filter == id) { vm.filter.value = id } },
                    height = 38.dp, radius = 12.dp, size = 14.sp, pad = 13.dp,
                )
            }
            Column(Modifier.weight(1f).fillMaxWidth().panel(16.dp)) {
                Row(Modifier.fillMaxWidth().background(V.PanelFoot).padding(horizontal = 18.dp, vertical = 10.dp)) {
                    Caps("No.", modifier = Modifier.width(64.dp)); Caps("Order", modifier = Modifier.weight(1f)); Caps("Time", modifier = Modifier.width(60.dp))
                    T("TOTAL", 12.sp, 800, V.Text3, Modifier.width(112.dp), align = TextAlign.End, spacing = 1.2.sp)
                    Caps("Status", modifier = Modifier.width(132.dp).padding(start = 18.dp))
                }
                if (ui.loaded && rows.isEmpty()) {
                    Column(Modifier.weight(1f).fillMaxWidth().padding(24.dp), Arrangement.spacedBy(4.dp, Alignment.CenterVertically), Alignment.CenterHorizontally) {
                        val day = if (ui.back == 0) "today" else "that day"
                        T(if (q.isNotBlank()) "No receipt $day for “${q.trim()}”" else if (filter != "all") "None of these $day" else if (ui.own) "None of yours $day yet" else "No receipts $day yet", 16.sp, 700, lines = 2, align = TextAlign.Center)
                        T(
                            when {
                                q.isNotBlank() && ui.back == 0 && !ui.oldest -> "Customer numbers start again at 01 each day. An earlier day is behind the arrow."
                                q.isNotBlank() -> "Try the customer number, the table, or the end of the receipt number."
                                filter != "all" -> "All shows every receipt of the day."
                                ui.own -> "You see the orders you opened or were paid for. Someone who may see all receipts has the rest."
                                else -> "A receipt shows here as soon as an order is paid."
                            },
                            14.sp, 500, V.Text2, lines = 2, align = TextAlign.Center,
                        )
                    }
                } else LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list) {
                    groups.forEach { g ->
                        val one = g.rows.singleOrNull()
                        if (one != null) item(key = one.id) { Line(one, one.id == open?.row?.id, vm.time(one.time)) { vm.choose(one.id) } }
                        else {
                            val shown = g.ticketId in unfolded
                            item(key = "order-" + g.ticketId) {
                                GroupLine(g, shown, !shown && open?.row?.ticketId == g.ticketId, vm.time(g.rows.first().time)) {
                                    if (shown) unfolded = unfolded - g.ticketId
                                    else { unfolded = unfolded + g.ticketId; if (open?.row?.ticketId != g.ticketId) vm.choose(g.rows.first().id) }
                                }
                            }
                            if (shown) items(g.rows.sortedBy { it.bill }, key = { it.id }) { r -> BillLine(r, r.id == open?.row?.id, vm.time(r.time)) { vm.choose(r.id) } }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().background(V.PanelFoot).padding(horizontal = 18.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                    val some = rows.size < ui.rows.size
                    T((if (some) "${rows.size} of " else "") + "${ui.rows.size} ${if (ui.rows.size == 1) "receipt" else "receipts"}" + (if (ui.own) " of yours" else ""), 14.sp, 600, V.Text2)
                    Gap()
                    if (ui.money) {
                        if (ui.given > 0) T("Given back ${Money.format(ui.given)}", 14.sp, 600, V.AmberText)
                        T("Day’s sales ${Money.format(ui.sales)}", 14.sp, 800)
                    }
                }
            }
        }
        Column(Modifier.width(352.dp).fillMaxHeight().panel(16.dp)) {
            val o = open
            if (o == null) Column(Modifier.fillMaxSize().padding(30.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                VIcon(VI.Receipt, 30.dp, V.Text3)
                Spacer(Modifier.height(10.dp))
                T("Tap a receipt to see it here", 15.sp, 600, V.Text2, align = TextAlign.Center, lines = 2)
            } else Panel(o, vm, onView = { papers.showId(o.row.id) }, onRefund = { papers.showId(it) }, onAsk = { asking = it }, onOrder = onOrder)
        }
    }

    // the paper itself, to look at: what is done to it is done on this screen
    ReceiptDialog(papers, look = true)

    val close = { asking = null }
    if (asking == Asking.Date) DateSheet(vm, close)
    open?.let { o ->
        when (asking) {
            Asking.Cancel -> CancelSheet(o, vm, close)
            Asking.Edit -> EditSheet(o, vm, close, onOrder)
            Asking.Payment -> PaymentSheet(o, vm, close)
            Asking.Send -> SendSheet(o, vm, close)
            else -> Unit
        }
    }
}

@Composable
private fun Step(icon: String, on: Boolean, onClick: () -> Unit) {
    Box(Modifier.width(42.dp).height(42.dp).clip(RoundedCornerShape(9.dp)).then(if (on) Modifier.clickable(onClick = onClick) else Modifier), contentAlignment = Alignment.Center) {
        VIcon(icon, 19.dp, if (on) V.Text else V.Off)
    }
}

@Composable
private fun StatusChip(s: ReceiptDay.Status) = when (s) {
    ReceiptDay.Status.Paid -> Chip("Paid", V.GreenWash, V.GreenText)
    ReceiptDay.Status.Part -> Chip("Part refunded", V.AmberWash, V.AmberText)
    ReceiptDay.Status.Cancelled -> Chip("Cancelled", V.RedWash, V.RedText)
}

@Composable
private fun Line(r: DayRow, on: Boolean, time: String, onClick: () -> Unit) {
    val gone = r.status == ReceiptDay.Status.Cancelled
    Row(
        Modifier.fillMaxWidth().height(58.dp).background(if (on) V.RowOn else Color.Transparent).clickable(onClick = onClick).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        T(r.no ?: "–", 21.sp, 800, if (r.no == null) V.Text3 else if (gone) V.Text2 else V.Text, Modifier.width(64.dp))
        Column(Modifier.weight(1f).padding(end = 8.dp)) {
            T(r.order, 15.sp, 700, if (gone) V.Text2 else V.Text)
            // one bill of several, alone here because the search or the filter left out the others
            says(r, if (r.bills > 1) "bill ${r.bill} of ${r.bills}" else null)?.let { T(it, 12.sp, 500, V.Text3) }
        }
        T(time, 15.sp, 600, V.Text2, Modifier.width(60.dp))
        T(Money.format(r.total), 15.sp, 800, if (gone) V.Text2 else V.Text, Modifier.width(112.dp), align = TextAlign.End, strike = gone)
        Box(Modifier.width(132.dp).padding(start = 18.dp)) { StatusChip(r.status) }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
}

// what is said under an order's name: which order at its table, whose it was, its bills
private fun says(r: DayRow, bills: String?): String? =
    listOfNotNull(r.visitSays, (r.customer ?: r.waiter)?.takeIf { it != r.order }, bills).joinToString(" · ").ifEmpty { null }

// An order paid in several bills: what they come to together. A tap opens it to them.
@Composable
private fun GroupLine(g: DayGroup, shown: Boolean, on: Boolean, time: String, onClick: () -> Unit) {
    val r = g.rows.first()
    val gone = g.status == ReceiptDay.Status.Cancelled
    Row(
        Modifier.fillMaxWidth().height(58.dp).background(if (on) V.RowOn else Color.Transparent).clickable(onClick = onClick).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        T(r.no ?: "–", 21.sp, 800, if (r.no == null) V.Text3 else if (gone) V.Text2 else V.Text, Modifier.width(64.dp))
        Row(Modifier.weight(1f).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f, fill = false)) {
                T(r.order, 15.sp, 700, if (gone) V.Text2 else V.Text)
                says(r, null)?.let { T(it, 12.sp, 500, V.Text3) }
            }
            Row(
                Modifier.clip(RoundedCornerShape(9.dp)).background(V.Key).padding(start = 10.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                T(if (g.some) "${g.rows.size} of ${r.bills} bills" else "${g.rows.size} bills", 13.sp, 700, V.Text2)
                VIcon(VI.Chevron, 15.dp, V.Text2, modifier = Modifier.rotate(if (shown) -90f else 90f))
            }
        }
        T(time, 15.sp, 600, V.Text2, Modifier.width(60.dp))
        T(Money.format(g.total), 15.sp, 800, if (gone) V.Text2 else V.Text, Modifier.width(112.dp), align = TextAlign.End, strike = gone)
        Box(Modifier.width(132.dp).padding(start = 18.dp)) { StatusChip(g.status) }
    }
    if (!shown) Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
}

// One of an order's bills, under it.
@Composable
private fun BillLine(r: DayRow, on: Boolean, time: String, onClick: () -> Unit) {
    val gone = r.status == ReceiptDay.Status.Cancelled
    Row(
        Modifier.fillMaxWidth().height(48.dp).background(if (on) V.RowOn else V.Well).clickable(onClick = onClick).padding(horizontal = 18.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Spacer(Modifier.width(64.dp))
        T("Bill ${r.bill} of ${r.bills}", 14.sp, 700, if (gone) V.Text2 else V.Text)
        T(r.number, 12.sp, 500, V.Text3, Modifier.weight(1f).padding(start = 10.dp, end = 8.dp))
        T(time, 14.sp, 600, V.Text2, Modifier.width(60.dp))
        T(Money.format(r.total), 14.sp, 700, if (gone) V.Text2 else V.Text, Modifier.width(112.dp), align = TextAlign.End, strike = gone)
        Box(Modifier.width(132.dp).padding(start = 18.dp)) { StatusChip(r.status) }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
}

@Composable
private fun ColumnScope.Panel(o: DayOpen, vm: DayReceiptsViewModel, onView: () -> Unit, onRefund: (String) -> Unit, onAsk: (Asking) -> Unit, onOrder: () -> Unit) {
    val names by vm.names.collectAsState()
    val busy by vm.busy.collectAsState()
    val r = o.row
    val paidBy = o.payments.map { names[it.payment_type_id]?.name ?: "Another type" }.distinct().joinToString(", ")
    Column(Modifier.fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 14.dp, bottom = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            T(r.no?.let { "Customer no. $it" } ?: r.order, 21.sp, 800, modifier = Modifier.weight(1f), spacing = (-0.3).sp)
            StatusChip(r.status)
        }
        T(listOfNotNull(r.order.takeIf { r.no != null }, r.visitSays, vm.time(r.time), r.waiter, paidBy.ifBlank { null }).joinToString(" · "), 13.sp, 600, V.Text2, lines = 2)
        T(r.number + if (o.bills > 1) " · bill ${o.bill} of ${o.bills} of this order" else "", 12.sp, 500, V.Text3)
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
        o.doc?.lines?.forEachIndexed { i, l ->
            // how many of the line were given back since: said on the line it was
            val done = o.lines?.getOrNull(i)?.takeIf { o.lines.size == o.doc.lines.size }?.done ?: 0
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                T(Docs.qty(l.qty), 14.sp, 800, V.Text2, Modifier.width(24.dp))
                Column(Modifier.weight(1f)) {
                    T(l.name, 14.sp, 600, if (done >= l.qty) V.Text3 else V.Text, lines = 2, strike = done >= l.qty)
                    if (l.mods.isNotEmpty()) T(l.mods.joinToString(", "), 12.sp, 500, V.Text3, lines = 2)
                    if (done in 1 until l.qty) T("${Docs.qty(done)} given back", 12.sp, 600, V.AmberText)
                }
                T(Money.format(l.amount), 14.sp, 700, if (done >= l.qty) V.Text3 else V.Text)
            }
        }
        o.doc?.discounts?.forEach { d -> Row { T(d.name, 13.sp, 600, V.Text2); Gap(); T("− " + Money.format(d.amount), 13.sp, 600, V.Text2) } }
        if ((o.doc?.service ?: 0L) != 0L) Row { T(L.serviceCharge, 13.sp, 600, V.Text2); Gap(); T(Money.format(o.doc!!.service), 13.sp, 600, V.Text2) }
    }
    Column(Modifier.fillMaxWidth().background(V.PanelFoot).padding(horizontal = 18.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) { T(L.total, 16.sp, 700); Gap(); T(Money.format(r.total), 20.sp, 800) }
        // each time something was given back; its slip opens on a tap
        o.refunds.forEach { b ->
            Row(Modifier.fillMaxWidth().clickable { onRefund(b.id) }, verticalAlignment = Alignment.CenterVertically) {
                T("Given back · ${vm.time(b.device_time)}", 13.sp, 700, V.AmberText); Gap(); T("− " + Money.format(b.total), 13.sp, 700, V.AmberText); VIcon(VI.Chevron, 14.dp, V.Text3)
            }
        }
        Pair2({ m -> Act("View", VI.Receipt, m, !busy, onView) }, { m -> Act("Print again", VI.Print, m, !busy) { vm.reprint(r.id) } })
        Pair2({ m -> Act("Send", VI.Note, m, !busy) { onAsk(Asking.Send) } }, { m -> Act("Same again", VI.Bolt, m, !busy && o.hasOrder) { vm.again(o, onOrder) } })
        // a cancelled receipt has nothing left on it to change
        if (o.open) {
            Pair2(
                { m -> Act("Edit order", VI.Swap, m, !busy) { onAsk(Asking.Edit) } },
                { m -> Act("Change payment", VI.Card, m, !busy && o.payments.any { names[it.payment_type_id]?.kind !in DayReceiptsViewModel.NOT_MONEY }) { onAsk(Asking.Payment) } },
            )
            VBtn("Cancel order", Modifier.fillMaxWidth(), V.RedWash, V.RedText, 46.dp, enabled = !busy, icon = VI.Close) { onAsk(Asking.Cancel) }
        }
    }
}

@Composable
private fun Pair2(a: @Composable (Modifier) -> Unit, b: @Composable (Modifier) -> Unit) =
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) { a(Modifier.weight(1f)); b(Modifier.weight(1f)) }

@Composable
private fun Act(label: String, icon: String, modifier: Modifier, on: Boolean, onClick: () -> Unit) =
    VBtn(label, modifier, V.Key, if (on) V.Text else V.Off, 46.dp, size = 14.sp, enabled = on, icon = icon, pad = 6.dp, onClick = onClick)

// how the money goes back, or how it was really paid
@Composable
private fun Types(types: List<PaymentTypeEntity>, on: String?, onPick: (String) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    types.chunked(4).forEach { row ->
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            row.forEach { t -> VBtn(t.name, Modifier.weight(1f), if (t.id == on) V.On else V.Key, if (t.id == on) V.OnText else V.Text, 50.dp, size = 14.sp, pad = 6.dp) { onPick(t.id) } }
            repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
        }
    }
}

// back the way it was paid, when money can go back that way
private fun wayBack(o: DayOpen, types: List<PaymentTypeEntity>) = o.payments.map { it.payment_type_id }.firstOrNull { id -> types.any { it.id == id } } ?: types.firstOrNull()?.id

@Composable
private fun KitchenSwitch(on: Boolean, onChange: (Boolean) -> Unit) =
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Well).clickable { onChange(!on) }.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(end = 12.dp), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            T("Tell the kitchen to stop", 15.sp, 700)
            T(if (on) "It gets a VOID ticket for what comes off." else "Nothing goes to the kitchen: the food is made already.", 13.sp, 500, V.Text2, lines = 2)
        }
        Toggle(on)
    }

private val REASONS = listOf("Customer changed their mind", "Rung up by mistake", "Took too long", "Something was wrong with it")

@Composable
private fun CancelSheet(o: DayOpen, vm: DayReceiptsViewModel, onClose: () -> Unit) {
    val types by vm.types.collectAsState()
    var type by remember(types) { mutableStateOf(wayBack(o, types)) }
    var reason by remember { mutableStateOf("") }
    var tell by remember { mutableStateOf(o.cooking) }
    Sheet(onClose, width = 620.dp, gap = 14.dp, top = true) {
        SheetHead(
            "Cancel ${vm.title(o.row).replaceFirstChar(Char::lowercase)}?",
            "${Money.format(o.left)} goes back to the customer. The receipt stays in the list, marked Cancelled." +
                if (o.bills > 1) " This order was paid in ${o.bills} bills: only bill ${o.bill} is cancelled." else "",
            onClose,
        )
        REASONS.chunked(2).forEach { two ->
            Pair2(
                { m -> VBtn(two[0], m, if (reason == two[0]) V.On else V.Key, if (reason == two[0]) V.OnText else V.Text, 46.dp, size = 14.sp) { reason = two[0] } },
                { m -> VBtn(two[1], m, if (reason == two[1]) V.On else V.Key, if (reason == two[1]) V.OnText else V.Text, 46.dp, size = 14.sp) { reason = two[1] } },
            )
        }
        Field(if (reason in REASONS) "" else reason, { reason = it.take(120) }, "Or type why")
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            T("Give the money back by", 14.sp, 700, V.Text2)
            Types(types, type) { type = it }
        }
        KitchenSwitch(tell) { tell = it }
        val ready = reason.isNotBlank() && type != null
        Pair2(
            { m -> VBtn("Keep it", m, height = 56.dp, onClick = onClose) },
            { m -> VBtn("Cancel, give back ${Money.format(o.left)}", m, if (ready) V.Red else V.RedWash, if (ready) Color.White else V.RedText, 56.dp, weight = 800, enabled = ready) { onClose(); vm.cancel(o, reason, type!!, tell) } },
        )
    }
}

@Composable
private fun EditSheet(o: DayOpen, vm: DayReceiptsViewModel, onClose: () -> Unit, onOrder: () -> Unit) {
    val types by vm.types.collectAsState()
    var type by remember(types) { mutableStateOf(wayBack(o, types)) }
    val lines = o.lines.orEmpty().filter { it.left > 0 }
    var off by remember { mutableStateOf<Map<String, Int>>(emptyMap()) } // what comes off, by line
    var amount by remember { mutableLongStateOf(0L) }
    var tell by remember { mutableStateOf(o.cooking) }
    val picks = off.filterValues { it > 0 }
    LaunchedEffect(off) { amount = if (picks.isEmpty()) 0 else vm.quote(o.row.id, picks) }
    Sheet(onClose, width = 620.dp, gap = 14.dp) {
        SheetHead("Edit ${vm.title(o.row).replaceFirstChar(Char::lowercase)}", "It is paid, so only the difference changes hands. Take off what the customer does not want; add what they want as well.", onClose)
        if (o.lines == null) T("This receipt cannot be given back item by item. Cancel it whole, or add to it.", 14.sp, 600, V.AmberText, lines = 2)
        lines.forEach { l ->
            val gone = off[l.id] ?: 0
            val keeps = l.left - gone
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    T(l.name, 16.sp, 700, if (keeps == 0) V.Text3 else V.Text, lines = 2, strike = keeps == 0)
                    if (gone > 0) T(if (keeps == 0) "Comes off" else "${Docs.qty(gone)} comes off", 13.sp, 600, V.AmberText)
                }
                if (l.whole) Stepper(Docs.qty(keeps), key = 44.dp, onDown = { off = off + (l.id to (gone + 1000).coerceAtMost(l.left)) }, onUp = { off = off + (l.id to (gone - 1000).coerceAtLeast(0)) })
                // sold by weight: it comes off whole or not at all
                else VBtn(if (gone > 0) "Put back" else "Take off", height = 46.dp, size = 14.sp) { off = off + (l.id to if (gone > 0) 0 else l.left) }
            }
        }
        if (picks.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row { T("Give back by", 14.sp, 700, V.Text2); Gap(); T(Money.format(amount), 18.sp, 800, V.AmberText) }
                Types(types, type) { type = it }
            }
            KitchenSwitch(tell) { tell = it }
        }
        if (picks.isEmpty()) VBtn("Add items", Modifier.fillMaxWidth(), V.Blue, Color.White, 56.dp, weight = 800, icon = VI.Plus, enabled = o.hasOrder) { onClose(); vm.add(o, onOrder) }
        else Pair2(
            { m -> VBtn("Take off, then add items", m, height = 56.dp, icon = VI.Plus, enabled = type != null && o.hasOrder) { onClose(); vm.takeOff(o, picks, type!!, tell, add = true, onOrder) } },
            { m -> VBtn("Give back ${Money.format(amount)}", m, V.Blue, Color.White, 56.dp, weight = 800, enabled = type != null && amount > 0) { onClose(); vm.takeOff(o, picks, type!!, tell, add = false) {} } },
        )
    }
}

@Composable
private fun PaymentSheet(o: DayOpen, vm: DayReceiptsViewModel, onClose: () -> Unit) {
    val types by vm.types.collectAsState()
    val names by vm.names.collectAsState()
    val paid = o.payments.groupBy { it.payment_type_id }.filterKeys { names[it]?.kind !in DayReceiptsViewModel.NOT_MONEY }
    var from by remember { mutableStateOf(paid.keys.firstOrNull()) }
    Sheet(onClose, width = 560.dp, gap = 16.dp) {
        SheetHead("How was it really paid?", "The amount stays the same. Who changed it and when is kept.", onClose)
        if (paid.size > 1) Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            T("Which payment", 14.sp, 700, V.Text2)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                paid.forEach { (id, list) -> VBtn("${names[id]?.name ?: "Another"} · ${Money.format(list.sumOf { it.amount })}", Modifier.weight(1f), if (id == from) V.On else V.Key, if (id == from) V.OnText else V.Text, 50.dp, size = 14.sp, pad = 8.dp) { from = id } }
            }
        }
        T("It was rung up as ${names[from]?.name ?: "another type"}. Change it to", 14.sp, 700, V.Text2, lines = 2)
        Types(types.filter { it.id != from }, null) { to -> from?.let { f -> onClose(); vm.correct(o.row.id, f, to) } }
    }
}

@Composable
private fun SendSheet(o: DayOpen, vm: DayReceiptsViewModel, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var to by remember { mutableStateOf("") }
    fun send(whatsapp: Boolean) {
        scope.launch {
            val text = vm.text(o.row.id)
            if (text != null) {
                val typed = to.trim()
                // what was typed goes to the app it suits: a number to WhatsApp, an address to e-mail
                val address = if (whatsapp) typed.takeIf { it.isNotEmpty() && '@' !in it } ?: o.phone else typed.takeIf { '@' in it } ?: o.email
                val trouble = share(context, text, "Your receipt", address, whatsapp)
                if (trouble != null) { Toaster.say(trouble); return@launch }
            }
            onClose()
        }
    }
    Sheet(onClose, width = 540.dp, gap = 16.dp, top = true) {
        SheetHead("Send the receipt", "It opens in this tablet's own app, ready to send.", onClose)
        Field(to, { to = it.take(80) }, listOfNotNull(o.phone, o.email).joinToString(" or ").ifEmpty { "Phone number or e-mail (you can also pick them in the app)" })
        Pair2({ m -> VBtn("WhatsApp", m, V.Blue, Color.White, 56.dp, weight = 800) { send(true) } }, { m -> VBtn("E-mail", m, height = 56.dp, weight = 800) { send(false) } })
    }
}

// A month at a time, Monday first. A day that was closed is lit: a tap opens it.
@Composable
private fun DateSheet(vm: DayReceiptsViewModel, onClose: () -> Unit) {
    val traded = remember { vm.tradedOn() }
    val today = remember { LocalDate.now() }
    var month by remember { mutableStateOf(YearMonth.from(today)) }
    val words = if (L.fr) Locale.FRANCE else Locale.UK
    Sheet(onClose, width = 480.dp, pad = 20.dp, gap = 8.dp) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            IconKey(VI.Back) { month = month.minusMonths(1) }
            T(month.month.getDisplayName(TextStyle.FULL_STANDALONE, words).replaceFirstChar(Char::uppercase) + " ${month.year}", 19.sp, 800, modifier = Modifier.weight(1f), align = TextAlign.Center)
            if (month < YearMonth.from(today)) IconKey(VI.Chevron) { month = month.plusMonths(1) } else Spacer(Modifier.width(44.dp))
        }
        val lead = month.atDay(1).dayOfWeek.value - 1
        (0 until lead + month.lengthOfMonth()).chunked(7).forEach { week ->
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                (0..6).forEach { i ->
                    val date = week.getOrNull(i)?.minus(lead)?.takeIf { it >= 0 }?.let { month.atDay(it + 1) }
                    val lit = date != null && (date == today || date in traded)
                    Box(
                        Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(10.dp)).background(if (lit) V.Key else Color.Transparent)
                            .then(if (date == today) Modifier.border(1.5.dp, V.Blue, RoundedCornerShape(10.dp)) else Modifier)
                            .then(if (lit) Modifier.clickable { onClose(); if (date == today) vm.today() else vm.pick(date!!) } else Modifier),
                        contentAlignment = Alignment.Center,
                    ) { if (date != null) T("${date.dayOfMonth}", 15.sp, if (lit) 800 else 500, if (lit) V.Text else V.Off) }
                }
            }
        }
        T(if (traded.isEmpty()) "No day has been closed on this till yet." else "The lit days have receipts.", 13.sp, 500, V.Text3, Modifier.padding(top = 4.dp))
    }
}
