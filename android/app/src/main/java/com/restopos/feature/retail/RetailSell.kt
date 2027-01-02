package com.restopos.feature.retail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.common.Money
import com.restopos.core.common.Scanner
import com.restopos.core.data.CategoryTree
import com.restopos.core.data.DiscountPick
import com.restopos.core.data.ExchangeDraft
import com.restopos.core.data.LinePrice
import com.restopos.core.data.ReturnRules
import com.restopos.core.database.CategoryEntity
import com.restopos.core.database.DiscountEntity
import com.restopos.core.database.ItemEntity
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.free
import com.restopos.core.ui.Caps
import com.restopos.core.ui.FastKey
import com.restopos.core.ui.Field
import com.restopos.core.ui.Gap
import com.restopos.core.ui.GoRow
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.L
import com.restopos.core.ui.PayKey
import com.restopos.core.ui.LocalPictureStamps
import com.restopos.core.ui.PictureBand
import com.restopos.core.ui.PictureSquare
import com.restopos.core.ui.pictureKey
import com.restopos.core.ui.Rail
import com.restopos.core.ui.RailKey
import com.restopos.core.ui.ScanKey
import com.restopos.core.ui.ScanPill
import com.restopos.core.ui.SellFit
import com.restopos.core.ui.Sheet
import com.restopos.core.ui.SheetHead
import com.restopos.core.ui.T
import com.restopos.core.ui.TotalRow
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import com.restopos.core.ui.anyPictured
import com.restopos.core.ui.inSight
import com.restopos.core.ui.press
import com.restopos.feature.customers.CustomerPicker
import com.restopos.feature.more.MoreSheets
import com.restopos.feature.more.MoreViewModel
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val HM = SimpleDateFormat("HH:mm", Locale.US)

// A barcode, as six bars: the mark on the search box.
private const val BARS = "M4 6v12M8 6v12M11 6v12M15 6v12M18 6v12M20 6v12"

// A shop's sell screen, after the board the owner approved for selling: the
// products on the left (a box to scan or search into over the categories,
// listed down the side, and a card for each product with what is left of it),
// the sale on the right (its lines, what it comes to, Park, Discount, then
// Fast and Pay). The theme is the till's own: only the layout is the board's.
// more: the till's cash drawer, behind the More sheet's drawer and cash keys.
// onReceipts: where a refund or an exchange starts. onReceipt: a receipt's
// barcode was scanned here; its id goes to the Receipts screen, which opens it.
// onGift: a gift receipt's barcode was scanned; the Receipts screen reads it.
// onNote: a credit note's slip was scanned here; its number goes to Pay.
// onFast: the sale paid in cash, the exact amount, without the payment screen.
@Composable
// onDeposits: the Deposits screen, on the deposit whose slip was scanned if any (0113).
fun RetailSellScreen(vm: RetailViewModel, more: MoreViewModel, onPay: () -> Unit, onFast: () -> Unit, onReceipts: () -> Unit, onReceipt: (String) -> Unit, onStock: () -> Unit, onNote: (String) -> Unit = {}, onDeposits: (String?) -> Unit = {}, onAccounts: () -> Unit = {}, onCredit: () -> Unit = {}, onGift: (String) -> Unit = {}) {
    val ui by vm.ui.collectAsState()
    val picking by vm.picking.collectAsState()
    val asking by vm.asking.collectAsState()
    val parked by vm.parked.collectAsState()
    val exchange by vm.exchange.collectAsState()
    var sheet by remember { mutableStateOf<String?>(null) } // parked | discount | customer | clear | more | note | in | out | deposit | depositCustomer
    var noting by remember { mutableStateOf<SaleLine?>(null) }
    LaunchedEffect(Unit) { vm.open() }
    // while this screen is open, a scanned barcode rings its product up, and a receipt's opens the receipt
    LaunchedEffect(Unit) { Scanner.codes.collect { vm.scanned(it, onReceipt, onNote, onDeposit = { n -> onDeposits(n) }, onGift = onGift) } }

    // On a screen that is not tall (a 10-inch, where the till is drawn larger: core/ui/ScreenFit)
    // the sale gives way, as an order's does: its head, its keys and Pay are a little
    // lower, which leaves the sale one more line. On one that is not wide, the list of
    // categories and the sale are narrower (core/ui/SellParts). A large screen is drawn in full.
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val low = maxHeight < 600.dp
        val narrow = SellFit.narrow(maxWidth)
        Row(Modifier.fillMaxSize().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Products(vm, narrow, Modifier.weight(1f))
            Sale(
                ui, parked.size, exchange, vm, low, narrow, onParked = { sheet = "parked" }, onCustomer = { sheet = "customer" }, onDiscount = { sheet = "discount" }, onDeposit = { sheet = "deposit" },
                onClear = { sheet = "clear" }, onMore = { sheet = "more" }, onSaleNote = { sheet = "note" }, onNote = { noting = it }, onPay = onPay, onFast = onFast,
            )
        }
    }

    picking?.let { VariantSheet(it, vm) }
    asking?.let { NumSheet(it) { vm.closeAsk() } }
    noting?.let { l ->
        NoteSheet("Note on this line", l.name + (l.variant?.let { ", $it" } ?: ""), l.line.note, "Gift wrapped, engraving, a serial number…", onDismiss = { noting = null }) { note -> vm.setNote(l.line.id, note); noting = null }
    }
    // cash in and cash out are the till's own, the ones Settings opens
    MoreSheets(more, sheet?.takeIf { it == "in" || it == "out" }, onDismiss = { sheet = null }, onCloseShift = {})
    when (sheet) {
        "more" -> SaleMore(ui, vm, onDismiss = { sheet = null }) { pick ->
            when (pick) {
                "receipts" -> { sheet = null; onReceipts() }
                "stock" -> { sheet = null; onStock() }
                "deposits" -> { sheet = null; onDeposits(null) }
                "accounts" -> { sheet = null; onAccounts() }
                "credit" -> { sheet = null; onCredit() }
                "drawer" -> { sheet = null; more.openDrawer() }
                else -> sheet = pick // note | in | out
            }
        }
        "note" -> NoteSheet("Note on this sale", "It prints on the receipt.", ui.ticket?.note, "To be collected Friday, a gift, an order number…", onDismiss = { sheet = null }) { note -> vm.setSaleNote(note); sheet = null }
        "parked" -> ParkedSheet(parked.map { ParkedRow(it.id, it.ticket.order_no ?: "Sale", it.lines.filter { l -> !l.line.paid }.size, it.due, it.openedAt) }, onDismiss = { sheet = null }) { id -> vm.resume(id); sheet = null }
        "discount" -> DiscountSheet(ui, vm) { sheet = null }
        "customer" -> CustomerPicker(ui.ticket?.customer_id, what = "sale", onDismiss = { sheet = null }) { id -> vm.setCustomer(id); sheet = null }
        // a deposit (0113): the customer is picked from the sheet, which opens again after
        "depositCustomer" -> CustomerPicker(ui.ticket?.customer_id, what = "deposit", onDismiss = { sheet = "deposit" }) { id -> vm.setCustomer(id); sheet = "deposit" }
        "deposit" -> {
            val dv: DepositsViewModel = androidx.hilt.navigation.compose.hiltViewModel()
            TakeDepositSheet(ui.totals.total, ui.ticket?.customer_id, ui.customer, dv, onCustomer = { sheet = "depositCustomer" }, onDismiss = { sheet = null }) { sheet = null; vm.open() }
        }
        "clear" -> Sheet(onDismiss = { sheet = null }, width = 520.dp) {
            SheetHead("Clear this sale?", "Every line comes off it. Nothing was paid, so nothing is refunded.") { sheet = null }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Keep it", Modifier.weight(1f), height = 60.dp) { sheet = null }
                VBtn("Clear the sale", Modifier.weight(1f), V.Red, Color.White, 60.dp, weight = 800) { sheet = null; vm.clear() }
            }
        }
    }
}

// ---------------------------------------------------------------- the sale

@Composable
private fun Sale(
    ui: SaleUi, parked: Int, exchange: ExchangeDraft?, vm: RetailViewModel, low: Boolean, narrow: Boolean,
    onParked: () -> Unit, onCustomer: () -> Unit, onDiscount: () -> Unit, onClear: () -> Unit, onMore: () -> Unit, onSaleNote: () -> Unit,
    onNote: (SaleLine) -> Unit, onPay: () -> Unit, onFast: () -> Unit, onDeposit: () -> Unit = {},
) {
    Column(Modifier.width(SellFit.sale(narrow)).fillMaxHeight().clip(RoundedCornerShape(20.dp)).background(V.Panel)) {
        // the sale and how many things are on it; the sales set aside; More; clearing it
        Row(
            Modifier.fillMaxWidth().padding(start = 16.dp, end = 6.dp, top = if (low) 4.dp else 8.dp, bottom = if (low) 4.dp else 6.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                T("Sale", 19.sp, 800, spacing = (-0.3).sp)
                if (!ui.empty) T("(${ui.count})", 15.sp, 700, V.Text3, Modifier.padding(bottom = 1.dp))
            }
            if (parked > 0) {
                Box(Modifier.height(30.dp).press { onParked() }.clip(RoundedCornerShape(15.dp)).background(V.AmberWash).padding(horizontal = 11.dp), contentAlignment = Alignment.Center) {
                    T("$parked parked", 12.sp, 700, V.AmberText)
                }
            }
            // More is for an empty sale too: the receipt a customer asks for again is the one just paid
            IconKey(VI.More, bg = Color.Transparent, tint = V.Text, icon = 22.dp, width = 3f, onClick = onMore)
            if (!ui.empty) IconKey(VI.Trash, bg = Color.Transparent, tint = V.Text3, onClick = onClear)
        }

        // who the sale is for
        val named = ui.customer != null
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 12.dp).height(40.dp).clip(RoundedCornerShape(12.dp))
                .then(if (named) Modifier.background(V.Key) else Modifier.border(1.dp, V.Stroke2, RoundedCornerShape(12.dp)))
                .clickable(onClick = onCustomer).padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            VIcon(VI.Person, 18.dp, if (named) V.Text else V.BlueText)
            T(ui.customer ?: "Add customer", 14.sp, 700, if (named) V.Text else V.BlueText, Modifier.weight(1f))
            // what they have on credit notes: Pay offers it
            if (ui.credit > 0) T("${Money.format(ui.credit)} credit", 13.sp, 800, V.GreenText)
            VIcon(VI.Chevron, 16.dp, V.Text3)
        }
        Spacer(Modifier.height(8.dp))

        // an exchange: what comes back, kept until this sale is paid
        exchange?.let { ex ->
            Row(
                Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp).clip(RoundedCornerShape(14.dp)).background(V.BlueWash).padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T("Exchange · ${ex.number}", 14.sp, 800, V.BlueSoft)
                    T("${ex.lines} ${if (ex.lines == 1) "line comes" else "lines come"} back, worth ${Money.format(ex.credit)}. Nothing is refunded until this sale is paid.", 12.sp, 600, V.Text2, lines = 2)
                }
                IconKey(VI.Close, bg = Color.Transparent, tint = V.Text2) { vm.cancelExchange() }
            }
        }

        // a collection (0113): these goods were held on a deposit, which pays first
        ui.collecting?.let { d ->
            Row(
                Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, bottom = 8.dp).clip(RoundedCornerShape(14.dp)).background(V.GreenWash).padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T("Collecting · ${d.number}", 14.sp, 800, V.GreenText)
                    T("${Money.format(d.free.coerceAtLeast(0))} paid on it goes first at Pay. The prices are the ones the deposit kept.", 12.sp, 600, V.Text2, lines = 2)
                }
            }
        }

        if (ui.empty) {
            Column(Modifier.weight(1f).fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally) {
                T(if (exchange != null) "Scan what the customer takes instead" else "Scan a product to start", 16.sp, 700)
                T("or tap one on the left", 14.sp, 500, V.Text2)
            }
        } else {
            // a line just added is brought into sight: what was scanned last is what the cashier looks for
            val list = rememberLazyListState()
            val had = remember { intArrayOf(ui.lines.size) }
            LaunchedEffect(ui.lines.size) {
                if (ui.lines.size > had[0]) list.animateScrollToItem(ui.lines.size - 1)
                had[0] = ui.lines.size
            }
            LazyColumn(
                Modifier.weight(1f).fillMaxWidth(), list,
                contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                items(ui.lines, key = { it.line.id }) { l -> Line(l, ui.open == l.line.id, vm, onNote) }
            }
        }

        Column(
            Modifier.fillMaxWidth().background(V.PanelFoot).padding(start = 16.dp, end = 16.dp, top = if (low) 8.dp else 12.dp, bottom = if (low) 10.dp else 14.dp),
            verticalArrangement = Arrangement.spacedBy(if (low) 6.dp else 8.dp),
        ) {
            // the note on the whole sale, as the receipt will carry it: tap to change it
            ui.ticket?.note?.takeIf { it.isNotBlank() }?.let { note ->
                Row(Modifier.fillMaxWidth().clickable(onClick = onSaleNote), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    VIcon(VI.Note, 16.dp, V.Text3)
                    T("“$note”", 13.sp, 600, V.Text2, Modifier.weight(1f), lines = 2, height = 17.sp)
                }
            }
            Column(verticalArrangement = Arrangement.spacedBy(if (low) 2.dp else 4.dp)) {
                Small(L.subtotal, Money.format(ui.listed))
                if (ui.off != 0L) Small("Discounts" + (ui.discount?.let { " · ${it.name}" } ?: ""), Money.format(-ui.off))
                if (ui.totals.tax != 0L) Small(if (ui.taxOnTop == 0L) "VAT, included" else "VAT", Money.format(ui.totals.tax))
                if (ui.totals.rounding != 0L) Small("Rounding", Money.format(ui.totals.rounding))
            }
            // an exchange: what is left once the goods that come back have paid
            // their part, and what the shop's policy does with goods worth more:
            // where no money goes back, how much the customer must still add
            val state = if (exchange == null || ui.empty) null else ReturnRules.payState(exchange.policy, ui.totals.total, exchange.credit)
            val due = if (exchange == null || ui.empty) ui.totals.total else ui.totals.total - exchange.credit
            val settled = state == ReturnRules.PayState.Even
            val short = state is ReturnRules.PayState.Short
            TotalRow(
                when (state) { is ReturnRules.PayState.Back -> "Give back"; is ReturnRules.PayState.Note -> "On a credit note"; is ReturnRules.PayState.Short -> "Still to add"; else -> L.total },
                ui.count, Money.format(if (due < 0) -due else due), low,
            )
            val key = if (low) 40.dp else 44.dp
            // Deposit (0113): the sale held for the customer, with part paid; not on an exchange or a collection
            val deposit = ui.deposits && exchange == null && ui.collecting == null
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                VBtn("Park sale", Modifier.weight(1f), height = key, radius = 12.dp, pad = 10.dp, fg = if (ui.empty) V.Off else V.Text) { vm.park() }
                VBtn(
                    if (ui.discount != null) "Discount · ${ui.discount.name}" else if (deposit) "Discount" else "Discount on sale", Modifier.weight(if (deposit) 1f else 1.35f),
                    height = key, radius = 12.dp, pad = 10.dp, fg = if (ui.empty) V.Off else V.Text, icon = if (deposit) null else VI.Tag, onClick = onDiscount,
                )
                if (deposit) VBtn("Deposit", Modifier.weight(1f), height = key, radius = 12.dp, pad = 10.dp, fg = if (ui.empty) V.Off else V.BlueText, weight = 800) {
                    // a deposit keeps each line's price: a discount on the whole sale has no line to stay on
                    if (ui.discount != null) com.restopos.core.ui.Toaster.say("Take the discount off the sale first, or give it on the lines: a deposit keeps each line's price.")
                    else if (!ui.empty && vm.mayPay()) onDeposit()
                }
            }
            GoRow(low) {
                // an exchange is settled on the payment screen, which asks how the difference goes
                if (exchange == null) FastKey(!ui.empty, SellFit.fast(narrow)) { if (vm.mayPay()) onFast() }
                PayKey(
                    when (state) { is ReturnRules.PayState.Back -> "Give back"; is ReturnRules.PayState.Note -> "Credit note"; is ReturnRules.PayState.Short -> "Add more to exchange"; else -> if (settled) "Exchange" else L.pay },
                    !ui.empty && !short,
                ) { if (vm.mayPay()) onPay() }
            }
        }
    }
}

@Composable
private fun Small(label: String, value: String) {
    Row(Modifier.fillMaxWidth()) {
        T(label, 14.sp, 500, V.Text2, Modifier.weight(1f))
        T(value, 14.sp, 600, V.Text2)
    }
}

// One line, on a card: what it is and what it comes to, then the price it is
// sold at and how many. The minus of the last one is a bin: it takes the line
// off. Tapped, the card shows the keys for what else can be done to the line.
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Line(l: SaleLine, open: Boolean, vm: RetailViewModel, onNote: (SaleLine) -> Unit) {
    val line = l.line
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (open) V.RowOn else V.Key2)) {
        Column(
            Modifier.fillMaxWidth().clickable { vm.toggle(line.id) }.padding(start = 12.dp, end = 10.dp, top = 8.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                T(l.name, 15.sp, 700, modifier = Modifier.weight(1f), lines = 2, height = 19.sp)
                l.was?.let { T(Money.format(it), 12.5.sp, 500, V.Text3, Modifier.padding(top = 2.dp), strike = true) }
                T(Money.format(l.amount), 15.sp, 800)
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T(LinePrice.sub(l.variant, line.list_price, line.unit_price, line.price_label, l.weighed) { Money.format(it) }, 13.sp, 500, V.Text2, lines = 2, height = 17.sp)
                    line.note?.takeIf { it.isNotBlank() }?.let { T("“$it”", 13.sp, 500, V.Text3, lines = 2, height = 17.sp) }
                }
                if (l.weighed) {
                    // what is weighed has a weight, not a count: tap to weigh it again
                    Box(
                        Modifier.height(40.dp).press { vm.askQty(l) }.clip(RoundedCornerShape(10.dp)).background(V.Panel).border(1.dp, V.Stroke, RoundedCornerShape(10.dp)).padding(horizontal = 12.dp),
                        contentAlignment = Alignment.Center,
                    ) { T(LinePrice.qty(line.qty, true), 14.sp, 800) }
                    Box(Modifier.size(40.dp).press(0.92f) { vm.remove(line.id) }, contentAlignment = Alignment.Center) { VIcon(VI.Trash, 17.dp, V.RedText) }
                } else {
                    Row(Modifier.clip(RoundedCornerShape(10.dp)).background(V.Panel).border(1.dp, V.Stroke, RoundedCornerShape(10.dp)), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(42.dp, 40.dp).press(0.92f) { vm.bump(l, -1) }, contentAlignment = Alignment.Center) {
                            if (line.qty <= 1000) VIcon(VI.Trash, 17.dp, V.RedText) else T("−", 20.sp, 700)
                        }
                        Box(Modifier.widthIn(min = 34.dp).height(40.dp).clickable { vm.askQty(l) }.padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                            T(LinePrice.qty(line.qty, false), 15.sp, 800)
                        }
                        Box(Modifier.size(42.dp, 40.dp).press(0.92f) { vm.bump(l, 1) }, contentAlignment = Alignment.Center) { T("+", 20.sp, 700) }
                    }
                }
            }
        }
        if (open && line.deposit_line_id != null) {
            // a line from a deposit is sold at the price the deposit kept: it is taken off, or left
            Row(Modifier.fillMaxWidth().inSight().padding(start = 12.dp, end = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                T("From a deposit, at the price it kept", 13.sp, 600, V.Text2, Modifier.weight(1f))
                Box(Modifier.height(44.dp).press { vm.remove(line.id) }.clip(RoundedCornerShape(22.dp)).background(V.RedWash).padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                    T("Leave it on the deposit", 14.sp, 700, V.RedText)
                }
            }
        } else if (open) {
            FlowRow(Modifier.fillMaxWidth().inSight().padding(start = 12.dp, end = 12.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val label = line.price_label.takeIf { line.price_kind == "discount" }
                LineKey("No discount", line.price_kind == null) { vm.noDiscount(l) }
                listOf(10, 20).forEach { pct -> LineKey("$pct% off", label == "$pct% off") { vm.percentOff(l, pct) } }
                LineKey(if (label != null && label != "10% off" && label != "20% off") label else "Other %", label != null && label != "10% off" && label != "20% off" && label.endsWith("% off")) { vm.askPercent(l) }
                LineKey("Rs off", label != null && !label.endsWith("% off")) { vm.askAmountOff(l) }
                LineKey("Change price", line.price_kind == "override", plain = true) { vm.askPrice(l) }
                LineKey(if (line.note.isNullOrBlank()) "Note" else "Change note", false, plain = true) { onNote(l) }
                Box(Modifier.height(44.dp).press { vm.remove(line.id) }.clip(RoundedCornerShape(22.dp)).background(V.RedWash).padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                    T(L.remove, 14.sp, 700, V.RedText)
                }
            }
        }
    }
}

@Composable
internal fun StepKey(sign: String, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).press(0.92f, onClick).clip(RoundedCornerShape(12.dp)).background(V.Key), contentAlignment = Alignment.Center) { T(sign, 20.sp, 700) }
}

@Composable
private fun LineKey(label: String, on: Boolean, plain: Boolean = false, onClick: () -> Unit) {
    Box(
        Modifier.height(44.dp).press(onClick = onClick).clip(RoundedCornerShape(22.dp)).background(if (on) V.On else if (plain) Color.Transparent else V.Key)
            .then(if (plain && !on) Modifier.border(1.dp, V.Stroke2, RoundedCornerShape(22.dp)) else Modifier).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) { T(label, 14.sp, 700, if (on) V.OnText else V.Text) }
}

// ---------------------------------------------------------------- the products

@Composable
private fun Products(vm: RetailViewModel, narrow: Boolean, modifier: Modifier) {
    val cats by vm.cats.collectAsState()
    val cat by vm.cat.collectAsState()
    val q by vm.query.collectAsState()
    val items by vm.products.collectAsState()
    val left by vm.left.collectAsState()
    val variants by vm.variantCounts.collectAsState()
    val counts by vm.catCounts.collectAsState()
    val byId = remember(cats) { cats.associateBy { it.id } }
    val searching = q.isNotBlank()
    val scan by vm.scanMode.collectAsState()
    val band = anyPictured(items, { it.id }) { it.picture_id }
    // the top categories, the one picked open to its subs; a top one's number holds its subs' products
    val rows = remember(cats, cat, counts) { CategoryTree.rows(cats, cat, counts) }

    Column(modifier.fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            // scan mode: nothing to type into, so nothing brings the keyboard up
            if (scan) ScanPill(Modifier.weight(1f))
            else Box(Modifier.weight(1f)) {
                Field(
                    q, { vm.query.value = it.take(60) }, "Scan, or search a name, SKU or barcode", Modifier.fillMaxWidth(), height = 52.dp, bg = V.Panel, size = 16.sp,
                    leading = { VIcon(BARS, 22.dp, V.BlueText) }, onDone = { vm.enter() },
                )
                if (searching) {
                    Box(Modifier.align(Alignment.CenterEnd).padding(end = 8.dp)) { IconKey(VI.Close, size = 40.dp, onClick = { vm.query.value = "" }) }
                }
            }
            ScanKey(scan, 52.dp) { vm.setScanMode(it) }
        }
        Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Rail(SellFit.rail(narrow)) {
                item(key = "all") { RailKey("All", null, !searching && cat == null) { vm.pickCat(null) } }
                // an open top one and its "All" row share an id, so the depth is in the key
                items(rows, key = { "${it.id}/${it.depth}" }) { r -> RailKey(r.label, r.count, !searching && r.on, indent = r.depth > 0) { vm.pickCat(r.id) } }
            }
            LazyVerticalGrid(GridCells.Adaptive(150.dp), Modifier.weight(1f).fillMaxHeight(), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (items.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
                    T(
                        if (searching) "Nothing matches “${q.trim()}”. A scanned code that no product carries adds nothing." else (if (com.restopos.core.data.Journey.alone) "No products here yet. They are added on Products & stock." else "No products here yet. They are added in the back office, under Products."),
                        15.sp, 500, V.Text2, Modifier.padding(40.dp), lines = 3,
                    )
                }
                items(items, key = { it.id }) { i -> SellTile(i, byId[i.category_id], left[i.id]?.qty, variants[i.id] ?: 0, band) { vm.tap(i) } }
            }
        }
    }
}

@Composable
internal fun CatKey(label: String, on: Boolean, onClick: () -> Unit) {
    Box(Modifier.height(44.dp).press(onClick = onClick).clip(RoundedCornerShape(22.dp)).background(if (on) V.On else V.Panel).padding(horizontal = 18.dp), contentAlignment = Alignment.Center) {
        T(label, 14.sp, 700, if (on) V.OnText else V.Text2)
    }
}

// What a card says of a product's stock, and how loudly. "Not stocked" is a
// product whose stock nobody counts (a service, a bag).
private fun stockNote(i: ItemEntity, cat: CategoryEntity?, left: Long?, variants: Int): Pair<String, Color> {
    val counted = i.track_stock || cat?.is_stock == true
    val weighed = i.sold_by == "weight"
    val qty = left ?: 0L
    return when {
        !i.is_available -> "Not on sale" to V.Text3
        variants > 0 -> (if (counted) "$variants variants, ${LinePrice.left(qty, weighed).lowercase()}" else "$variants variants") to V.Text2
        !counted -> "Not stocked" to V.Text2
        else -> LinePrice.left(qty, weighed) to when (LinePrice.stock(qty)) { LinePrice.Stock.Plenty -> V.Text2; LinePrice.Stock.Few -> V.AmberText; LinePrice.Stock.None -> V.RedText }
    }
}

// A product: its category, its name, its price, and what is left of it.
// band: the grid it is in shows pictures (anyPictured), so the card has its
// picture along the top and the name and the price under it; the category's
// name, which the keys above the grid say already, gives its line to that.
// The products' pane of the stock screens (ProductPane) draws these.
@Composable
internal fun Tile(i: ItemEntity, cat: CategoryEntity?, left: Long?, variants: Int, band: Boolean, onClick: () -> Unit) {
    val weighed = i.sold_by == "weight"
    val (note, tone) = stockNote(i, cat, left, variants)
    val ink = if (i.is_available) V.Text else V.Text3
    Column(Modifier.press(0.97f, onClick).clip(RoundedCornerShape(18.dp)).background(V.Panel)) {
        // V.Key: lighter than the card, so the band of a product with no picture is not a hole in it (V.Well is the screen's own colour)
        if (band) PictureBand(i.id, i.name, V.Key, off = !i.is_available, picture = i.picture_id)
        Column(
            Modifier.fillMaxWidth().height(if (band) 96.dp else 118.dp).padding(horizontal = 14.dp, vertical = if (band) 10.dp else 14.dp),
            verticalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (!band) T(cat?.name ?: "", 12.sp, 600, V.Text2)
                T(i.name, 15.sp, 700, ink, lines = 2, height = 19.sp)
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Column {
                    // on promotion (0110): the price in red, what it was struck through above it
                    i.promo_was?.let { T("was ${Money.format(it)}", 11.sp, 600, V.Text3, strike = true) }
                    T(if (i.open_price) "Enter price" else Money.format(i.price) + if (weighed) " /kg" else "", 16.sp, 800, if (i.promo_was != null && i.is_available) V.RedText else ink)
                }
                Gap()
                T(note, 12.sp, 700, tone, align = TextAlign.End, lines = 2, height = 15.sp)
            }
        }
    }
}

// A product's card on the sell screen. In a grid that shows pictures its
// picture is along the top with what is left of it on the picture's corner,
// and under it the name and the price alone, on one line each: four cards
// to a row (three on a 10-inch) leave no room for more. A grid that shows no
// picture has the cards Tile draws, which say it all in words.
@Composable
private fun SellTile(i: ItemEntity, cat: CategoryEntity?, left: Long?, variants: Int, band: Boolean, onClick: () -> Unit) {
    if (!band) { Tile(i, cat, left, variants, false, onClick); return }
    val weighed = i.sold_by == "weight"
    val (note, tone) = stockNote(i, cat, left, variants)
    val ink = if (i.is_available) V.Text else V.Text3
    Column(Modifier.press(0.97f, onClick).clip(RoundedCornerShape(16.dp)).background(V.Panel)) {
        Box {
            // V.Key: lighter than the card, so the band of a product with no picture is not a hole in it
            PictureBand(i.id, i.name, V.Key, off = !i.is_available, picture = i.picture_id)
            Box(
                Modifier.align(Alignment.BottomStart).padding(8.dp).height(24.dp).clip(RoundedCornerShape(12.dp)).background(V.Panel).padding(horizontal = 9.dp),
                contentAlignment = Alignment.Center,
            ) { T(note, 12.sp, 800, tone) }
        }
        Column(Modifier.fillMaxWidth().height(60.dp).padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.SpaceBetween) {
            T(i.name, 14.5.sp, 700, ink)
            T(if (i.open_price) "Enter price" else Money.format(i.price) + if (weighed) " /kg" else "", 15.sp, 800, ink)
        }
    }
}

// ---------------------------------------------------------------- the sheets

// Which one: its options as keys, the last of them with what is left of each.
// A product whose variants say nothing about options is a plain list.
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun VariantSheet(p: VariantPick, vm: RetailViewModel) {
    val k = p.options.size
    val plain = k == 0 || p.variants.any { (p.values[it.id]?.size ?: 0) != k }
    // it opens on the first variant that has stock, else the first
    val first = remember(p) { p.variants.firstOrNull { (p.left[it.id] ?: 0) > 0 } ?: p.variants.first() }
    var chosen by remember(p) { mutableStateOf(first.id) }
    val picked = p.variants.firstOrNull { it.id == chosen } ?: first
    val sel = p.values[picked.id].orEmpty()
    val leftOf = { id: String -> (p.left[id] ?: 0).toLong() }
    val tone = { n: Long, on: Boolean -> if (on) V.OnSub else when (LinePrice.stock(n)) { LinePrice.Stock.Plenty -> V.Text2; LinePrice.Stock.Few -> V.AmberText; LinePrice.Stock.None -> V.RedText } }

    Sheet(onDismiss = { vm.closePicker() }, width = 560.dp, pad = 24.dp, gap = 18.dp) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            // the picked one's picture (server 0143): its colour's or its own, else the product's
            val stamps = LocalPictureStamps.current
            PictureSquare(pictureKey(stamps, pictureKey(stamps, p.item.id, p.item.picture_id), picked.picture_id), 72.dp, V.Key)
            T(p.item.name, 22.sp, 800, modifier = Modifier.weight(1f), lines = 2)
            T(Money.format(picked.price), 18.sp, 800)
        }
        if (plain) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                p.variants.forEach { v ->
                    val on = v.id == chosen
                    Column(
                        Modifier.height(68.dp).widthIn(min = 120.dp).press { chosen = v.id }.clip(RoundedCornerShape(14.dp)).background(if (on) V.On else V.Key).padding(horizontal = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        T(v.name, 16.sp, 800, if (on) V.OnText else V.Text)
                        if (p.counted) T(LinePrice.left(leftOf(v.id), false), 12.sp, 700, tone(leftOf(v.id), on))
                    }
                }
            }
        } else {
            p.options.forEachIndexed { i, option ->
                val values = p.variants.mapNotNull { p.values[it.id]?.getOrNull(i) }.distinct()
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    T(option, 14.sp, 600, V.Text2)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        values.forEach { value ->
                            // the variant this key leads to: this value with the others as they are, else the first that has this value
                            val want = sel.toMutableList().also { if (i < it.size) it[i] = value }
                            val to = p.variants.firstOrNull { p.values[it.id] == want } ?: p.variants.firstOrNull { p.values[it.id]?.getOrNull(i) == value }
                            val on = sel.getOrNull(i) == value
                            val last = i == k - 1
                            val exact = p.variants.firstOrNull { p.values[it.id] == want }
                            Column(
                                Modifier.height(if (last && p.counted) 68.dp else 52.dp).widthIn(min = if (last) 92.dp else 0.dp)
                                    .press { to?.let { chosen = it.id } }.clip(RoundedCornerShape(14.dp)).background(if (on) V.On else V.Key).padding(horizontal = 22.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically), horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                T(value, if (last) 17.sp else 15.sp, if (last) 800 else 700, if (on) V.OnText else if (exact == null) V.Text3 else V.Text)
                                // what is left of this one, with the other options as picked
                                if (last && p.counted) {
                                    if (exact == null) T("None", 12.sp, 700, V.Text3)
                                    else T(LinePrice.left(leftOf(exact.id), false), 12.sp, 700, tone(leftOf(exact.id), on))
                                }
                            }
                        }
                    }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            VBtn("Cancel", Modifier.weight(1f), height = 56.dp, radius = 16.dp, size = 16.sp) { vm.closePicker() }
            val out = p.counted && leftOf(picked.id) <= 0
            VBtn("Add ${picked.name}" + if (out) " (shows out, still sells)" else "", Modifier.weight(2f), V.Green, V.GreenInk, 56.dp, 16.dp, 16.sp, 800) { vm.pick(p.item, picked) }
        }
    }
}

// A number typed on the till's own keys: how many, how heavy, a price, a discount.
@Composable
internal fun NumSheet(a: NumAsk, onDismiss: () -> Unit) {
    var typed by remember(a) { mutableStateOf(a.start) }
    fun press(key: String) {
        typed = when (key) {
            "C" -> ""
            "⌫" -> typed.dropLast(1)
            "." -> if (a.decimals == 0 || typed.contains('.')) typed else if (typed.isEmpty()) "0." else "$typed."
            else -> {
                val whole = typed.substringBefore('.')
                val frac = typed.substringAfter('.', "")
                when {
                    typed.contains('.') && frac.length >= a.decimals -> typed
                    !typed.contains('.') && whole.length >= 7 -> typed
                    typed == "0" -> key
                    else -> typed + key
                }
            }
        }
    }
    Sheet(onDismiss = onDismiss, width = 420.dp, pad = 22.dp, gap = 14.dp) {
        SheetHead(a.title, a.sub, onDismiss)
        Row(Modifier.fillMaxWidth().height(64.dp).clip(RoundedCornerShape(14.dp)).background(V.Well).padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            if (a.unit == "Rs") T("Rs", 18.sp, 700, V.Text2)
            Gap()
            T(typed.ifEmpty { "0" }, 30.sp, 800, if (typed.isEmpty()) V.Text3 else V.Text)
            if (a.unit.isNotEmpty() && a.unit != "Rs") { Spacer(Modifier.width(8.dp)); T(a.unit, 18.sp, 700, V.Text2) }
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(listOf("7", "8", "9"), listOf("4", "5", "6"), listOf("1", "2", "3"), listOf(if (a.decimals > 0) "." else "C", "0", "⌫")).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { key ->
                        Box(Modifier.weight(1f).height(60.dp).press(0.95f) { press(key) }.clip(RoundedCornerShape(14.dp)).background(V.Key), contentAlignment = Alignment.Center) {
                            T(key, 22.sp, 700, if (key == "C") V.RedText else V.Text)
                        }
                    }
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            VBtn("Cancel", Modifier.weight(1f), height = 56.dp, radius = 16.dp) { onDismiss() }
            VBtn("Done", Modifier.weight(2f), V.Green, V.GreenInk, 56.dp, 16.dp, 16.sp, 800) { val out = typed; onDismiss(); a.done(out) }
        }
    }
}

// A note being typed: on one line, or on the whole sale.
@Composable
private fun NoteSheet(title: String, sub: String, was: String?, hint: String, onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var note by remember(was) { mutableStateOf(was ?: "") }
    Sheet(onDismiss = onDismiss, width = 520.dp, top = true) {
        SheetHead(title, sub, onDismiss)
        Field(note, { note = it.take(120) }, hint, Modifier.fillMaxWidth(), height = 56.dp, onDone = { onSave(note) })
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (!was.isNullOrBlank()) VBtn("Take the note off", Modifier.weight(1f), V.RedWash, V.RedText, 56.dp) { onSave("") }
            VBtn("Save", Modifier.weight(1f), V.Green, V.GreenInk, 56.dp, weight = 800) { onSave(note) }
        }
    }
}

// What else the counter needs besides ringing up, after the More of a
// restaurant's order: the last receipt again, where a refund starts, a note
// on the sale, the drawer. What the sale panel already has a key for (park,
// discount, customer, clear) is not said twice.
@Composable
private fun SaleMore(ui: SaleUi, vm: RetailViewModel, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    // the receipt this till issued last; read when the sheet opens
    var last by remember { mutableStateOf<ReceiptEntity?>(null) }
    var read by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { last = vm.lastReceipt(); read = true }
    val note = ui.ticket?.note?.takeIf { it.isNotBlank() }
    Sheet(onDismiss = onDismiss, width = 620.dp) {
        SheetHead(L.more, "For this sale and this till", onDismiss)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val r = last
            MoreKey(
                VI.Print, "Reprint last receipt",
                when { r != null -> (if (r.type == "refund") "Refund " else "") + "${r.number} · ${Money.format(r.total)}"; read -> "This till has issued no receipt yet"; else -> "" },
                Modifier.weight(1f), live = r != null,
            ) { r?.let { vm.reprint(it); onDismiss() } }
            MoreKey(VI.Receipt, "Refund or exchange", "Find the receipt, then what comes back", Modifier.weight(1f)) { onPick("receipts") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MoreKey(VI.Search, "Stock check", "What the shop holds of a product", Modifier.weight(1f)) { onPick("stock") }
            // an empty sale takes no note; one left on it can still be taken off
            MoreKey(VI.Note, "Sale note", note ?: if (ui.empty) "Ring something up first" else "Prints on the receipt", Modifier.weight(1f), live = !ui.empty || note != null) { onPick("note") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MoreKey(VI.Cash, "Open the cash drawer", "Without a sale. It is written down.", Modifier.weight(1f)) { onPick("drawer") }
            MoreKey(VI.Plus, "Cash in", "Money put into the drawer", Modifier.weight(1f)) { onPick("in") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MoreKey(VI.Minus, "Cash out", "Money taken out of the drawer", Modifier.weight(1f)) { onPick("out") }
            // a shop's deposits (0113): goods held for customers
            if (ui.deposits || ui.depositsPending) MoreKey(VI.Receipt, "Deposits", "Goods held for customers: pay, collect, cancel", Modifier.weight(1f)) { onPick("deposits") }
            else Spacer(Modifier.weight(1f))
        }
        // a shop's customer accounts (0114): who owes, and money taken on their bills
        // and the other way round, its credit notes (0109): who has money to spend here
        val owing = ui.accounts || ui.accountsPending
        if (owing || ui.notes) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (owing) MoreKey(VI.Receipt, "Accounts", "Customers who owe: take a payment, print a statement", Modifier.weight(1f)) { onPick("accounts") }
            if (ui.notes) MoreKey(VI.Receipt, "Credit notes", "What a customer has to spend, and their slips again", Modifier.weight(1f)) { onPick("credit") }
            if (!owing || !ui.notes) Spacer(Modifier.weight(1f))
        }
    }
}

// One key of the More sheet: what it does, and under it what it would do it to.
@Composable
private fun MoreKey(icon: String, label: String, sub: String, modifier: Modifier, live: Boolean = true, onClick: () -> Unit) {
    Row(
        modifier.height(68.dp).clip(RoundedCornerShape(12.dp)).background(V.Key).then(if (live) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        VIcon(icon, 20.dp, if (live) V.Dim else V.Off)
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            T(label, 15.sp, 700, if (live) V.Text else V.Off)
            if (sub.isNotEmpty()) T(sub, 12.5.sp, 600, if (live) V.Text2 else V.Text3)
        }
    }
}

class ParkedRow(val id: String, val no: String, val lines: Int, val due: Long, val since: Long)

// The sales set aside. Tapping one brings it back; the sale on screen, if it
// holds anything, is parked in its place.
@Composable
private fun ParkedSheet(rows: List<ParkedRow>, onDismiss: () -> Unit, onPick: (String) -> Unit) {
    Sheet(onDismiss = onDismiss, width = 560.dp) {
        SheetHead("Parked sales", "Tap one to bring it back. The sale on the screen is parked in its place.", onDismiss)
        if (rows.isEmpty()) T("Nothing is parked.", 15.sp, 600, V.Text2)
        rows.forEach { r ->
            Row(
                Modifier.fillMaxWidth().height(64.dp).press { onPick(r.id) }.clip(RoundedCornerShape(14.dp)).background(V.Key).padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T(r.no, 16.sp, 800)
                    T("${r.lines} ${if (r.lines == 1) "line" else "lines"} · parked at ${HM.format(Date(r.since))}", 13.sp, 500, V.Text2)
                }
                T(Money.format(r.due), 16.sp, 800)
                VIcon(VI.Chevron, 18.dp, V.Text3)
            }
        }
    }
}

// A discount on the whole sale: one of the back office's, or one typed.
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DiscountSheet(ui: SaleUi, vm: RetailViewModel, onDismiss: () -> Unit) {
    var discounts by remember { mutableStateOf<List<DiscountEntity>>(emptyList()) }
    LaunchedEffect(Unit) { discounts = vm.discounts() }
    Sheet(onDismiss = onDismiss, width = 620.dp) {
        SheetHead("Discount on the sale", "Taken off every line in proportion when the sale is paid. A discount on one line is on the line itself.", onDismiss)
        if (discounts.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                discounts.forEach { d ->
                    val on = ui.discount?.discountId == d.id
                    VBtn(
                        d.name + " · " + (if (d.type == "percent") "${d.value}%" else Money.format(d.value)) + (if (d.requires_approval) " · manager" else ""),
                        bg = if (on) V.On else V.Key, fg = if (on) V.OnText else V.Text, height = 54.dp,
                    ) { vm.setDiscount(DiscountPick(d.id, d.type, d.value, d.name), d.requires_approval); onDismiss() }
                }
            }
            Caps("Or type one")
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(5, 10, 15, 20).forEach { pct ->
                val on = ui.discount?.discountId == null && ui.discount?.type == "percent" && ui.discount.value == pct.toLong()
                VBtn("$pct%", Modifier.weight(1f), if (on) V.On else V.Key, if (on) V.OnText else V.Text, 54.dp) { vm.setDiscount(DiscountPick(null, "percent", pct.toLong(), "$pct%")); onDismiss() }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VBtn("Another percentage", Modifier.weight(1f), height = 54.dp) { onDismiss(); vm.askSaleDiscount(percent = true) }
            VBtn("Rupees off", Modifier.weight(1f), height = 54.dp) { onDismiss(); vm.askSaleDiscount(percent = false) }
        }
        if (ui.discount != null) VBtn("Take the discount off", Modifier.fillMaxWidth(), V.RedWash, V.RedText) { vm.setDiscount(null); onDismiss() }
    }
}
