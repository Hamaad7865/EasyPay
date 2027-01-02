package com.restopos.feature.today

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.Money
import com.restopos.core.data.Approvals
import com.restopos.core.data.DocLines
import com.restopos.core.data.PosSettings
import com.restopos.core.data.OrderInfo
import com.restopos.core.data.ServiceRepository
import com.restopos.core.data.StaffSession
import com.restopos.core.data.TodayFigures
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import com.restopos.core.ui.Chip
import com.restopos.core.ui.L
import com.restopos.core.ui.ScreenHead
import com.restopos.core.ui.T
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.panel
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.mapLatest
import kotlinx.coroutines.flow.stateIn
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import javax.inject.Inject

data class TodayUi(
    val loaded: Boolean = false,
    val net: Long = 0,
    val gross: Long = 0,
    val refunded: Long = 0,
    val refunds: Int = 0,
    val checks: Int = 0,
    val lastSale: String? = null, // when the latest sale was rung up: "14:05"
    // what the same weekday had come to by this time a week ago; 0 when this till has nothing of it
    val before: Long = 0,
    val weekday: String = "",
    val covers: Int = 0,
    val openDue: Long = 0,
    val openCount: Int = 0,
    val hours: List<TodayFigures.Hour> = emptyList(),
    val paid: List<TodayFigures.Share> = emptyList(),
    val channels: List<TodayFigures.Share> = emptyList(),
    val top: List<Pair<String, Long>> = emptyList(), // quantities in thousandths
    // a shop: no covers and no channels
    val retail: Boolean = false,
)

// Today's sales on this till, worked out from its own receipts: nothing here
// is a sample. Refunds come off the day they are made.
@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class TodayViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val service: ServiceRepository,
    private val staff: StaffSession,
    private val approvals: Approvals,
) : ViewModel() {
    // someone who may not see the figures can be shown them by someone who may
    private val shown = MutableStateFlow(false)
    val allowed: StateFlow<Boolean> = combine(staff.current, shown) { _, s -> s || staff.can("shift.view_report") }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), staff.can("shift.view_report"))
    fun unlock() = approvals.ask("shift.view_report", "see today's sales") { shown.value = true }

    // Every minute: the hours move on, and at midnight the day does, with nobody touching the till.
    private val clock = flow { while (true) { emit(Unit); delay(60_000 - System.currentTimeMillis() % 60_000) } }

    val ui: StateFlow<TodayUi> = flow { emit(session.deviceId() to session.storeId()) }.flatMapLatest { (device, store) ->
        if (device == null || store == null) flowOf(TodayUi(loaded = true))
        else clock.map { LocalDate.now() }.distinctUntilChanged().flatMapLatest { day ->
            val from = start(day.minusDays(7)) - 1 // the queries leave their first instant out
            combine(db.service().receiptsSince(device, from), service.orders(store), clock) { receipts, orders, _ -> receipts to orders }
                .mapLatest { (receipts, orders) -> read(device, day, receipts, orders) }
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), TodayUi())

    private fun start(day: LocalDate) = day.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
    private fun signed(type: String, amount: Long) = if (type == "refund") -amount else amount

    private suspend fun read(device: String, day: LocalDate, all: List<ReceiptEntity>, orders: List<OrderInfo>): TodayUi {
        val zone = ZoneId.systemDefault()
        val start = start(day)
        val now = System.currentTimeMillis()
        fun at(ms: Long) = Instant.ofEpochMilli(ms).atZone(zone)
        fun byHour(rows: List<ReceiptEntity>) = rows.groupBy { at(it.device_time).hour }.mapValues { e -> e.value.sumOf { signed(it.type, it.total) } }
        val today = all.filter { it.device_time >= start }
        val (sales, refunds) = today.partition { it.type != "refund" }
        val weekAgo = all.filter { it.device_time < start(day.minusDays(6)) }
        val tickets = sales.map { it.ticket_id }.distinct()
        val byTicket = today.map { it.ticket_id }.distinct().chunked(800).flatMap { db.service().ticketsById(it) }.associateBy { it.id }
        val types = db.catalog().diningOptions().associateBy { it.id }
        val pay = db.ops().allPaymentTypes().associateBy { it.id }
        val paid = db.ops().paidBetween(device, start - 1, now + 60_000).groupBy { pay[it.payment_type_id]?.name ?: "Other" }
        val channels = today.groupBy { r -> byTicket[r.ticket_id]?.dining_option_id?.let { types[it]?.name } ?: "Other" }
        val open = orders.filter { it.open && it.lines.isNotEmpty() }
        return TodayUi(
            loaded = true, net = today.sumOf { signed(it.type, it.total) }, gross = sales.sumOf { it.total },
            refunded = refunds.sumOf { it.total }, refunds = refunds.size, checks = tickets.size,
            lastSale = sales.maxOfOrNull { it.device_time }?.let { CLOCK.format(at(it)) },
            before = weekAgo.filter { at(it.device_time).toLocalTime() <= at(now).toLocalTime() }.sumOf { signed(it.type, it.total) },
            weekday = day.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.UK),
            covers = tickets.sumOf { byTicket[it]?.covers ?: 0 },
            openDue = open.sumOf { it.due }, openCount = open.size,
            hours = TodayFigures.hours(at(now).hour, byHour(today), sales.groupBy { at(it.device_time).hour }.mapValues { it.value.size }, byHour(weekAgo)),
            paid = TodayFigures.shares(paid.mapValues { e -> e.value.sumOf { signed(it.type, it.amount) } }),
            channels = TodayFigures.shares(channels.mapValues { e -> e.value.sumOf { signed(it.type, it.total) } }),
            top = db.service().bestSellers(device, start - 1).map { it.name to it.qty },
            retail = PosSettings.parse(db.ops().settings()).retail,
        )
    }

    private companion object { val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.UK) }
}

@Composable
fun TodayScreen(vm: TodayViewModel, serviceLine: String, onReports: () -> Unit = {}) {
    val ui by vm.ui.collectAsState()
    val allowed by vm.allowed.collectAsState()
    if (allowed) TodayReport(ui, serviceLine, onReports)
    else Column(Modifier.fillMaxSize().padding(40.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.CenterVertically)) {
        T(L.today, 26.sp, 700, spacing = (-0.6).sp)
        T("The day's figures are for those allowed to see them. Someone who is can show them with their PIN.", 15.sp, 500, V.Text2, lines = 3, align = TextAlign.Center)
        VBtn("Show the figures", bg = V.Blue, fg = Color.White, height = 56.dp, pad = 24.dp) { vm.unlock() }
    }
}

private val GAP = 16.dp // between panels
private val INSET = 24.dp // inside one
private val WIDE = 840.dp // from here on, panels stand side by side

// The day on one page, the most important first: what it came to and how its
// hours went; three figures; then how it was paid and what sold.
@Composable
fun TodayReport(ui: TodayUi, serviceLine: String, onReports: () -> Unit = {}) = BoxWithConstraints(Modifier.fillMaxSize()) {
    val wide = maxWidth >= WIDE
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(GAP)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(GAP)) {
            ScreenHead("$serviceLine · this till", L.todayTitle, Modifier.weight(1f))
            // other days, and the other figures: the till's reports
            VBtn("Reports", height = 48.dp, pad = 20.dp, icon = VI.Note) { onReports() }
        }
        // the first read takes a moment: no zeros that are not so
        if (!ui.loaded) return@Column
        if (wide) Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).panel()) {
            Taken(ui, Modifier.width(344.dp).padding(INSET))
            Box(Modifier.width(1.dp).fillMaxHeight().background(V.RowLine))
            DayChart(ui.hours, ui.weekday, Modifier.weight(1f).padding(INSET))
        } else Column(Modifier.fillMaxWidth().panel()) {
            Taken(ui, Modifier.fillMaxWidth().padding(INSET))
            Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
            DayChart(ui.hours, ui.weekday, Modifier.fillMaxWidth().padding(INSET), lines = 2)
        }
        Facts(ui, wide)
        val panels: List<@Composable (Modifier) -> Unit> = listOfNotNull(
            { m -> Shares("How it was paid", ui.paid, "No payments yet today.", m) },
            { m -> Sellers(ui.top, m) },
            // a shop sells one way, over the counter: there are no channels to tell apart
            if (ui.retail) null else { m -> Shares("Sales by channel", ui.channels, "No sales yet today.", m) },
        )
        if (wide) Row(Modifier.fillMaxWidth().height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(GAP)) { panels.forEach { it(Modifier.weight(1f).fillMaxHeight()) } }
        else panels.forEach { it(Modifier.fillMaxWidth()) }
    }
}

// What the day came to, against last week, and how the figure is made up.
@Composable
private fun Taken(ui: TodayUi, modifier: Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        T("Net sales", 15.sp, 600, V.Text2)
        val net = Money.format(ui.net)
        // the whole figure, however long: never "Rs 1,234…"
        T(net, when { net.length <= 12 -> 46; net.length <= 14 -> 40; net.length <= 16 -> 34; else -> 28 }.sp, 800, if (ui.net < 0) V.RedText else V.Text, spacing = (-1.2).sp, height = 54.sp)
        if (ui.before > 0) {
            val up = ui.net >= ui.before
            val pct = Math.abs(Math.round((ui.net - ui.before) * 100.0 / ui.before))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("${if (up) "+" else "-"}${grouped(pct)}%", if (up) V.GreenWash else V.RedWash, if (up) V.GreenText else V.RedText, height = 28.dp, size = 14.sp, pad = 10.dp)
                T("vs last ${ui.weekday} by now", 14.sp, 500, V.Text2)
            }
        } else T("No sales last ${ui.weekday} to compare with", 14.sp, 500, V.Text2, lines = 2)
        Spacer(Modifier.weight(1f).heightIn(min = 12.dp))
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Sum("Sold", Money.format(ui.gross))
            Sum(if (ui.refunds == 0) "Refunded" else "Refunded, ${counted(ui.refunds, "return")}", Money.format(-ui.refunded), if (ui.refunded > 0) V.RedText else V.Text)
            if (ui.before > 0) Sum("Last ${ui.weekday} by now", Money.format(ui.before), V.Text2)
        }
    }
}

@Composable
private fun Sum(label: String, amount: String, color: Color = V.Text) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        T(label, 15.sp, 500, V.Text2, Modifier.weight(1f))
        T(amount, 15.sp, 700, color)
    }
}

private fun grouped(n: Long) = "%,d".format(Locale.US, n)
private fun counted(n: Int, one: String) = if (n == 1) "1 $one" else "${grouped(n.toLong())} ${one}s"

@Composable
private fun Facts(ui: TodayUi, wide: Boolean) {
    val average = Money.format(if (ui.checks > 0) ui.net / ui.checks else 0)
    val over = if (ui.refunded > 0) "After refunds" else "Net sales over ${counted(ui.checks, if (ui.retail) "sale" else "check")}"
    val last = ui.lastSale?.let { "Last one at $it" } ?: "None yet"
    val rows = if (ui.retail) listOf(
        Triple("Sales", grouped(ui.checks.toLong()), last),
        Triple("Average sale", average, if (ui.checks == 0) "None yet" else over),
        Triple("Parked", Money.format(ui.openDue), if (ui.openCount == 0) "Nothing waiting" else "${counted(ui.openCount, "sale")} waiting"),
    ) else listOf(
        Triple("Covers", grouped(ui.covers.toLong()), if (ui.covers > 0) "${Money.format(ui.net / ui.covers)} per head" else "No table served yet"),
        Triple("Average check", average, if (ui.checks == 0) "None closed yet" else "${counted(ui.checks, "check")} closed"),
        Triple("Still open", Money.format(ui.openDue), if (ui.openCount == 0) "No order in progress" else "${counted(ui.openCount, "order")} in progress"),
    )
    if (wide) Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).panel()) {
        rows.forEachIndexed { i, (label, value, sub) ->
            if (i > 0) Box(Modifier.width(1.dp).fillMaxHeight().background(V.RowLine))
            Column(Modifier.weight(1f).padding(horizontal = INSET, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                T(label, 14.sp, 600, V.Text2)
                T(value, 24.sp, 700, spacing = (-0.6).sp)
                T(sub, 13.sp, 500, V.Text2)
            }
        }
    } else Column(Modifier.fillMaxWidth().panel()) {
        rows.forEachIndexed { i, (label, value, sub) ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(V.RowLine))
            Row(Modifier.padding(horizontal = INSET, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) { T(label, 15.sp, 600); T(sub, 13.sp, 500, V.Text2, lines = 2) }
                T(value, 20.sp, 700)
            }
        }
    }
}

@Composable
private fun ListPanel(title: String, empty: String?, modifier: Modifier, rows: @Composable () -> Unit) {
    Column(modifier.panel().padding(INSET), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        T(title, 17.sp, 700)
        if (empty != null) T(empty, 15.sp, 500, V.Text2, lines = 2) else rows()
    }
}

// A name and its figure, over a bar for its part of the whole.
@Composable
private fun Measure(label: String, note: String?, figure: String, part: Float, color: Color = V.Text) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            T(label, 15.sp, 600, modifier = Modifier.weight(1f))
            T(figure, 15.sp, 700, color)
            if (note != null) T(note, 14.sp, 500, V.Text2, Modifier.width(44.dp), align = TextAlign.End)
        }
        Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(V.Key)) {
            if (part > 0f) Box(Modifier.fillMaxWidth(part.coerceIn(0.01f, 1f)).fillMaxHeight().clip(RoundedCornerShape(3.dp)).background(V.Blue))
        }
    }
}

@Composable
private fun Shares(title: String, rows: List<TodayFigures.Share>, empty: String, modifier: Modifier) =
    ListPanel(title, empty.takeIf { rows.isEmpty() }, modifier) {
        rows.forEach { Measure(it.label, it.pct?.let { p -> if (p == 0) "<1%" else "$p%" } ?: "", Money.format(it.amount), (it.pct ?: 0) / 100f, if (it.amount < 0) V.RedText else V.Text) }
    }

@Composable
private fun Sellers(top: List<Pair<String, Long>>, modifier: Modifier) =
    ListPanel("Best sellers", "Nothing sold yet today.".takeIf { top.isEmpty() }, modifier) {
        val most = top.maxOfOrNull { it.second }?.coerceAtLeast(1) ?: 1
        // what is sold by weight is not rounded to whole ones: 0.35 sold, not 0
        top.forEach { (name, qty) -> Measure(name, null, "${DocLines.shown(qty.toInt())} sold", qty.toFloat() / most) }
    }
