package com.restopos.feature.board

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.Money
import com.restopos.core.common.tableLabel
import com.restopos.core.data.Approvals
import com.restopos.core.data.Kitchen
import com.restopos.core.data.LineInfo
import com.restopos.core.data.NeedsApproval
import com.restopos.core.data.OrderInfo
import com.restopos.core.data.OrderOps
import com.restopos.core.data.OrderTrack
import com.restopos.core.data.Pickup
import com.restopos.core.data.PosSettings
import com.restopos.core.data.Send
import com.restopos.core.data.ServiceRepository
import com.restopos.core.data.StaffMember
import com.restopos.core.data.TicketRepository
import com.restopos.core.database.DiningOptionEntity
import com.restopos.core.database.EmployeeEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import com.restopos.core.ui.Chip
import com.restopos.core.ui.ClockSheet
import com.restopos.core.ui.Gap
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.L
import com.restopos.core.ui.Seg
import com.restopos.core.ui.SegOption
import com.restopos.core.ui.Sheet
import com.restopos.core.ui.SheetHead
import com.restopos.core.ui.T
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.time.ZoneId
import java.util.Date
import java.util.Locale
import javax.inject.Inject

// A card on the board. A takeaway or delivery is one card from the moment it
// is rung up until it has left. A table or a quick sale has a card for what
// the kitchen has not been sent yet, and one for each send until it is served.
sealed interface BoardCard {
    val key: String
    val stage: String // new | kitchen | ready
    val group: String // dine | counter | takeaway | delivery: the keys above the columns
    val wanted: Long // about when the guest wants it: the soonest is on top

    data class Whole(val order: OrderInfo) : BoardCard {
        override val key get() = order.id
        override val stage get() = order.ticket.stage ?: "new"
        override val group get() = order.kind
        override val wanted get() = order.ticket.due_at ?: Long.MAX_VALUE
    }
    data class Unsent(val order: OrderInfo) : BoardCard {
        override val key get() = "new-" + order.id
        override val stage get() = "new"
        override val group get() = if (order.kind == "dine") "dine" else "counter"
        override val wanted get() = order.openedAt
        val lines get() = order.lines.filter { it.line.sent_to_kitchen_at == null && !it.line.paid }
    }
    data class Sent(val send: Send, val prep: Long) : BoardCard {
        override val key get() = send.id
        override val stage get() = if (send.ready) "ready" else "kitchen"
        override val group get() = if (send.kind == "dine") "dine" else "counter"
        override val wanted get() = send.kds.created_at + prep
    }
}

// Every order on its way, in three columns.
@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class BoardViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val service: ServiceRepository,
    private val tickets: TicketRepository,
    private val orderOps: OrderOps,
    private val approvals: Approvals,
    private val kitchen: Kitchen,
) : ViewModel() {
    private val store = flow { emit(session.storeId()) }
    val cards: StateFlow<List<BoardCard>> = store.flatMapLatest { s ->
        if (s == null) flowOf(emptyList())
        else combine(service.orders(s), service.sends(s), db.ops().settingsFlow()) { all, sends, settings ->
            // an order type that goes to the kitchen when it is paid, or never, is not waiting to be sent
            val byHand = db.catalog().diningOptions().filter { it.kitchen == "save" }.map { it.id }.toSet()
            val prep = PosSettings.parse(settings).prepMinutes * 60_000L
            val cards = all.mapNotNull { o ->
                when {
                    o.ticket.stage != null && o.ticket.stage != "done" -> BoardCard.Whole(o)
                    o.open && o.unsent > 0 && !OrderTrack.ownStage(o.kind) && (o.ticket.dining_option_id == null || o.ticket.dining_option_id in byHand) -> BoardCard.Unsent(o)
                    else -> null
                }
            } + sends.map { BoardCard.Sent(it, prep) }
            cards.sortedBy { it.wanted }
        }
    }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val doneToday: StateFlow<Int> = store.flatMapLatest { s ->
        if (s == null) emptyFlow() else db.service().boardDone(s, LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli())
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), 0)

    // A new takeaway or delivery: the order screen opens empty, and the order
    // is made when the first item or the customer's name goes on it.
    fun start(kind: String, then: () -> Unit) = viewModelScope.launch {
        val type: DiningOptionEntity? = db.catalog().diningOptions().firstOrNull { it.kind == kind }
        if (type == null) { Toaster.say("There is no ${if (kind == "delivery") "delivery" else "takeaway"} order type. Add one in the back office, under Settings."); return@launch }
        tickets.startOrder(type.id)
        then()
    }

    fun open(o: OrderInfo, then: () -> Unit) = viewModelScope.launch {
        if (!o.open) { Toaster.say("${o.label} is paid. It only has to be handed over."); return@launch }
        tickets.select(o.id)
        then()
    }

    // A table's or quick sale's card: opens its order, while it has one open.
    fun open(s: Send, then: () -> Unit) = viewModelScope.launch {
        if (s.ticket.status != "open") { Toaster.say("${s.name} is paid. It only has to be served."); return@launch }
        tickets.select(s.ticket.id)
        then()
    }

    // Its key: at the pass (for a kitchen that only prints and cannot say so), then with the guest.
    fun act(s: Send) = viewModelScope.launch {
        if (!acting.add(s.id)) return@launch
        try {
            if (s.ready) kitchen.served(listOf(s.id)) else kitchen.bump(s.id, quiet = true)
            Toaster.say("${s.name} · " + if (s.ready) "served" else "ready")
        } finally { acting.remove(s.id) }
    }

    // What a table or a quick sale has not sent yet goes to the kitchen.
    fun send(o: OrderInfo) = viewModelScope.launch {
        if (!acting.add(o.id)) return@launch
        try {
            tickets.select(o.id)
            orderOps.save().fold(
                onSuccess = { r -> Toaster.say(r.trouble(o.name(), again = false) ?: "${o.name()} · sent to kitchen") },
                onFailure = { Toaster.say(it.message) },
            )
        } finally { acting.remove(o.id) }
    }

    // The cards whose key is at work: a second tap on one while the first is
    // still sending is not taken (it sent the order twice, or moved it on to
    // Ready straight after it went to the kitchen).
    private val acting = mutableSetOf<String>()

    // The key on a card: on to the next column, or to the payment when it is
    // collected unpaid.
    fun act(o: OrderInfo, toPay: () -> Unit, toOrder: () -> Unit) = viewModelScope.launch {
        if (!acting.add(o.id)) return@launch
        try { step(o, toPay, toOrder) } finally { acting.remove(o.id) }
    }

    private suspend fun step(o: OrderInfo, toPay: () -> Unit, toOrder: () -> Unit) {
        when (o.ticket.stage) {
            "new" -> {
                if (o.lines.isEmpty()) { tickets.select(o.id); toOrder(); return }
                tickets.select(o.id)
                orderOps.save().fold(
                    onSuccess = { r ->
                        // nothing left to send still means the kitchen has it all
                        if (db.tickets().ticket(o.id)?.stage == "new") tickets.setStage(o.id, "kitchen")
                        Toaster.say(r.trouble(o.label, again = false) ?: "${o.label} · sent to kitchen")
                    },
                    onFailure = { Toaster.say(it.message) },
                )
            }
            "kitchen" -> { tickets.setStage(o.id, "ready"); Toaster.say("${o.label} · ready") }
            "ready" -> {
                if (!o.paid && o.open) { tickets.select(o.id); toPay() }
                else { tickets.setStage(o.id, "done"); Toaster.say("${o.label} · " + if (o.kind == "delivery") "out for delivery" else "collected") }
            }
        }
    }

    // Nobody came for it. Paid, it only leaves the board. Not paid, it is
    // closed and goes on the day closing as lost: that takes the permission
    // to void what the kitchen has, and a cashier without it is asked for a
    // manager's PIN.
    fun noShow(o: OrderInfo, by: StaffMember? = null) {
        viewModelScope.launch {
            val unpaid = if (o.open && !o.paid) o.due else 0
            val out = tickets.noShow(o.id, unpaid, by)
            val need = out.exceptionOrNull() as? NeedsApproval
            if (need != null && by == null) approvals.ask(need.permission, need.what) { approver -> noShow(o, approver) }
            else out.fold({ Toaster.say("${o.label} · no-show" + if (unpaid > 0) " · ${Money.format(unpaid)} not paid" else "") }, { Toaster.say(it.message) })
        }
    }

    suspend fun riders(): List<EmployeeEntity> = session.storeId()?.let { db.staff().staff(it).first() } ?: emptyList()
    fun rider(o: OrderInfo, name: String) = viewModelScope.launch { tickets.setRider(o.id, name) }
    // the time turned to on the clock: today at that time; false, and said, when it has already passed
    fun at(o: OrderInfo, hour: Int, minute: Int): Boolean {
        val at = Pickup.at(hour, minute, System.currentTimeMillis(), ZoneId.systemDefault())
        if (at == null) { Toaster.say("That time has already passed"); return false }
        viewModelScope.launch { tickets.setDue(o.id, at) }
        return true
    }
    fun later(o: OrderInfo, minutes: Int) = viewModelScope.launch { tickets.setDue(o.id, (o.ticket.due_at ?: System.currentTimeMillis()) + minutes * 60_000L) }
}

// "Table 5", or the number a quick sale's customer was given
private fun OrderInfo.name(): String = table?.let { tableLabel(it.name) } ?: label

private val HM = SimpleDateFormat("HH:mm", Locale.US)

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BoardScreen(vm: BoardViewModel, onOrder: () -> Unit, onPay: () -> Unit) {
    val all by vm.cards.collectAsState()
    var only by rememberSaveable { mutableStateOf("all") } // one kind of order, or all
    val cards = if (only == "all") all else all.filter { it.group == only }
    val done by vm.doneToday.collectAsState()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { now = System.currentTimeMillis(); delay(15_000) } }
    var details by remember { mutableStateOf<OrderInfo?>(null) }
    var clock by remember { mutableStateOf<OrderInfo?>(null) }
    var gone by remember { mutableStateOf<OrderInfo?>(null) } // the order being marked a no-show

    Column(Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = 20.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T("$done collected today", 13.sp, 500, V.Text2)
                T(L.boardTitle, 26.sp, 700, spacing = (-0.6).sp)
            }
            Gap()
            VBtn(L.newDelivery, height = 52.dp, radius = 14.dp, pad = 20.dp) { vm.start("delivery", onOrder) }
            VBtn(L.newTakeaway, Modifier.shadow(8.dp, RoundedCornerShape(14.dp), spotColor = V.Blue), V.Blue, Color.White, 52.dp, 14.dp, pad = 22.dp) { vm.start("takeaway", onOrder) }
        }
        Seg(
            listOf("all" to "All", "dine" to L.tables, "counter" to L.quick, "takeaway" to L.takeaway, "delivery" to L.delivery)
                .map { (id, label) -> SegOption(label, only == id, (if (id == "all") all.size else all.count { it.group == id }).toString()) { only = id } },
            height = 38.dp, radius = 12.dp, size = 14.sp, pad = 13.dp,
        )
        Row(Modifier.weight(1f).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            listOf(Triple("new", "New", V.Blue), Triple("kitchen", "In the kitchen", Color(0xFFFFB020)), Triple("ready", "Ready", V.Ok)).forEach { (stage, label, color) ->
                val list = cards.filter { it.stage == stage }
                Column(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(22.dp)).background(V.Panel).padding(start = 12.dp, end = 12.dp, top = 14.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(Modifier.padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Box(Modifier.size(10.dp).clip(CircleShape).background(color))
                        T(label, 16.sp, 700)
                        T(list.size.toString(), 13.sp, 500, V.Text2)
                    }
                    LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (list.isEmpty()) item { T("Nothing here right now", 14.sp, 500, V.Text2, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 40.dp), align = androidx.compose.ui.text.style.TextAlign.Center) }
                        items(list, key = { it.key }) { c ->
                            when (c) {
                                is BoardCard.Whole -> { val o = c.order; Card(o, now, onOpen = { vm.open(o, onOrder) }, onDetails = { details = o }) { vm.act(o, onPay, onOrder) } }
                                is BoardCard.Unsent -> {
                                    val o = c.order
                                    FoodCard(o.name(), null, o.typeName, o.kind == "dine", o.waiter, o.paid, c.lines, "not sent yet", V.BlueText, L.send, onOpen = { vm.open(o, onOrder) }) { vm.send(o) }
                                }
                                is BoardCard.Sent -> {
                                    val s = c.send
                                    val m = ((now - (s.kds.bumped_at ?: s.kds.created_at)) / 60_000).coerceAtLeast(0)
                                    FoodCard(
                                        s.name, "#${s.kds.no}", s.typeName, s.kind == "dine", s.waiter, s.paid, s.lines,
                                        if (s.ready) (if (m == 0L) "ready now" else "ready for $m min") else "$m min in the kitchen",
                                        // the kitchen display's own colours: amber from 8 minutes, red from 15. Food that is up goes cold sooner.
                                        if (m >= (if (s.ready) 5 else 15)) V.RedText else if (m >= (if (s.ready) 2 else 8)) V.AmberText else if (s.ready) V.GreenText else V.Dim,
                                        if (s.ready) "Served" else "Mark ready", onOpen = { vm.open(s, onOrder) },
                                    ) { vm.act(s) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    details?.let { o ->
        var riders by remember { mutableStateOf<List<String>>(emptyList()) }
        LaunchedEffect(o.id) { riders = vm.riders().map { it.name } }
        Sheet(onDismiss = { details = null }, width = 560.dp) {
            SheetHead("${o.label} · ${o.ticket.name ?: "Walk-in"}", "When it is wanted" + if (o.kind == "delivery") ", and who brings it." else ".") { details = null }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                T("Due ${o.ticket.due_at?.let { HM.format(Date(it)) } ?: "—"}", 17.sp, 800, modifier = Modifier.weight(1f))
                // the clock face, for a time that is not a few minutes away
                IconKey(VI.Clock, size = 48.dp, tint = V.Text) { clock = o; details = null }
                VBtn("− 5 min", height = 48.dp) { vm.later(o, -5); details = null }
                VBtn("+ 5 min", height = 48.dp) { vm.later(o, 5); details = null }
                VBtn("+ 15 min", height = 48.dp) { vm.later(o, 15); details = null }
            }
            if (o.kind == "delivery") {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    riders.forEach { r ->
                        val on = o.ticket.rider == r
                        VBtn(r, bg = if (on) V.On else V.Key, fg = if (on) V.OnText else V.Text, height = 54.dp) { vm.rider(o, r); details = null }
                    }
                    if (o.ticket.rider != null) VBtn("No rider", bg = V.RedWash, fg = V.RedText, height = 54.dp) { vm.rider(o, ""); details = null }
                }
            }
            // nobody came for it: asked again before anything is closed
            if (o.lines.isNotEmpty()) VBtn("No-show", Modifier.fillMaxWidth(), V.RedWash, V.RedText, 52.dp) { gone = o; details = null }
        }
    }

    gone?.let { o ->
        val unpaid = o.open && !o.paid
        Sheet(onDismiss = { gone = null }, width = 560.dp) {
            SheetHead(
                "${o.label} · nobody came?",
                if (unpaid) "${Money.format(o.due)} was not paid. The order is closed with its items on it, and the day closing shows it under No-shows."
                else "It is paid: the sale stays as it is, and the order leaves the board.",
            ) { gone = null }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Keep it on the board", Modifier.weight(1f), height = 60.dp) { gone = null }
                VBtn("No-show", Modifier.weight(1f), V.RedWash, V.RedText, 60.dp, weight = 800) { gone = null; vm.noShow(o) }
            }
        }
    }

    clock?.let { o ->
        ClockSheet(
            "${o.label} · ${o.ticket.name ?: "Walk-in"}",
            (if (o.kind == "delivery") "When it is delivered." else "When it is picked up.") + " Turn the hand to the hour, then to the minutes.",
            o.ticket.due_at, onDismiss = { clock = null },
        ) { h, m -> if (vm.at(o, h, m)) clock = null }
    }
}

@Composable
private fun Card(o: OrderInfo, now: Long, onOpen: () -> Unit, onDetails: () -> Unit, onAct: () -> Unit) {
    val delivery = o.kind == "delivery"
    val paid = o.paid
    val due = o.ticket.due_at
    val d = due?.let { Math.round((it - now) / 60_000.0).toInt() }
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.Key).clickable(onClick = onOpen).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T(o.ticket.order_no ?: "—", 14.sp, 700)
            Chip(o.typeName, if (delivery) V.VioletWash else V.TealWash, if (delivery) V.VioletText else V.TealText)
            T(o.ticket.source ?: "", 12.sp, 500, V.Text2)
            Gap()
            Chip(if (paid) "Paid" else "To pay", if (paid) V.GreenWash else V.AmberWash, if (paid) V.GreenText else V.AmberText)
        }
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            T(o.ticket.name ?: "Walk-in", 18.sp, 700, modifier = Modifier.weight(1f), spacing = (-0.3).sp)
            T(o.ticket.phone ?: "", 13.sp, 500, V.Text2)
        }
        Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onDetails), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VIcon(VI.Clock, 16.dp, V.Text2)
            T(due?.let { HM.format(Date(it)) } ?: "—", 14.sp, 700)
            if (d != null) T(if (d > 0) "in $d min" else if (d == 0) "due now" else "${-d} min late", 14.sp, 700, if (d < 0) V.RedText else if (d <= 5) V.AmberText else V.Dim)
        }
        if (delivery) {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.VioletWash).clickable(onClick = onDetails).padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T(o.ticket.address ?: "Address to confirm", 14.sp, 700, lines = 2)
                T(o.ticket.rider?.let { "Rider · $it" } ?: "No rider yet · tap to pick one", 13.sp, 500, V.VioletText)
            }
        }
        T(
            if (o.lines.isEmpty()) "Nothing rung up yet" else o.lines.joinToString(", ") { "${it.units}× ${it.line.name_snapshot}" },
            14.sp, 500, V.Dim, lines = 3, height = 20.sp,
        )
        Row(Modifier.padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            T(Money.format(if (paid) o.total else o.due), 17.sp, 700, modifier = Modifier.weight(1f))
            VBtn(
                when (o.ticket.stage) {
                    "new" -> if (o.lines.isEmpty()) "Add items" else L.send
                    "kitchen" -> "Mark ready"
                    else -> if (!paid && o.open) "Collect & pay" else if (delivery) "Out for delivery" else "Collected"
                },
                bg = V.On, fg = V.OnText, height = 48.dp, size = 14.sp, pad = 18.dp, onClick = onAct,
            )
        }
    }
}

// A table's or a quick sale's food: where it goes, how long it has waited, what it is.
@Composable
private fun FoodCard(
    name: String, no: String?, type: String, dine: Boolean, waiter: String?, paid: Boolean, lines: List<LineInfo>,
    wait: String, waitColor: Color, key: String, onOpen: () -> Unit, onAct: () -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.Key).clickable(onClick = onOpen).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T(name, 18.sp, 700, spacing = (-0.3).sp)
            Chip(type, if (dine) V.BlueWash else V.TealWash, if (dine) V.BlueSoft else V.TealText)
            Gap()
            if (paid) Chip("Paid", V.GreenWash, V.GreenText)
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VIcon(VI.Clock, 16.dp, V.Text2)
            T(wait, 14.sp, 700, waitColor)
            Gap()
            T(listOfNotNull(waiter, no).joinToString(" · "), 13.sp, 500, V.Text2)
        }
        T(lines.joinToString(", ") { "${it.units}× ${it.line.name_snapshot}" }, 14.sp, 500, V.Dim, lines = 3, height = 20.sp)
        Row(Modifier.padding(top = 4.dp)) {
            Gap()
            VBtn(key, bg = V.On, fg = V.OnText, height = 48.dp, size = 14.sp, pad = 18.dp, onClick = onAct)
        }
    }
}
