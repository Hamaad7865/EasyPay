package com.restopos.feature.receipts

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.tableLabel
import com.restopos.core.data.Approvals
import com.restopos.core.data.CustomerNumber
import com.restopos.core.data.NeedsApproval
import com.restopos.core.data.OrderOps
import com.restopos.core.data.ReceiptDay
import com.restopos.core.data.RefundLine
import com.restopos.core.data.StaffMember
import com.restopos.core.data.StaffSession
import com.restopos.core.data.TicketRepository
import com.restopos.core.database.DayReceipt
import com.restopos.core.database.PaymentTypeEntity
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptPaymentEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.print.ReceiptDoc
import com.restopos.core.sync.SessionStore
import com.restopos.core.ui.Toaster
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.time.LocalDate
import java.util.Date
import java.util.Locale
import javax.inject.Inject

// One receipt of the day, as the list shows it and the search reads it.
data class DayRow(
    val id: String, val ticketId: String, val number: String, val time: Long, val total: Long,
    val orderNo: String?, val order: String, val table: String?, val kind: ReceiptDay.Kind,
    val back: Long, val status: ReceiptDay.Status, val waiter: String?, val customer: String?,
    val bill: Int = 1, val bills: Int = 1, // which bill of its order, of how many: a split check, or a bill paid in turns
    val visit: Int = 0, // which order of the day at its table; 0 where the table had only this one
) {
    // "05", as the customer is called; null for a table's
    val no: String? get() = if (table != null) null else CustomerNumber.digits(orderNo)

    // A table has no customer number, so two orders at Table 8 in a day are told apart by this.
    val visitSays: String? get() = if (visit == 0) null else ReceiptDay.nth(visit) + " order at this table"
}

// An order in the list with the bills it was paid in, the newest first. An
// order paid in several is one line that opens to its bills: four lines all
// saying Table 8 could be one table's split check or four tables' orders.
data class DayGroup(val rows: List<DayRow>) {
    val ticketId: String get() = rows.first().ticketId
    val total: Long get() = rows.sumOf { it.total }
    val status: ReceiptDay.Status get() = when {
        rows.all { it.status == ReceiptDay.Status.Paid } -> ReceiptDay.Status.Paid
        rows.all { it.status == ReceiptDay.Status.Cancelled } -> ReceiptDay.Status.Cancelled
        else -> ReceiptDay.Status.Part
    }
    // some of its bills are not in the list: the search or the filter left them out
    val some: Boolean get() = rows.size < rows.first().bills

    companion object {
        // in the order the list has them, each order where its first line is
        fun of(rows: List<DayRow>): List<DayGroup> = rows.groupBy { it.ticketId }.values.map { DayGroup(it) }
    }
}

data class DayUi(
    val loaded: Boolean = false,
    val back: Int = 0, // how many days back; 0 is today
    val label: String = "Today",
    val oldest: Boolean = true, // no day before this one
    val rows: List<DayRow> = emptyList(),
    val money: Boolean = false, // the day's totals, for those allowed to see them
    val sales: Long = 0,
    val given: Long = 0, // given back in the day, whichever day it was sold
    val own: Boolean = false, // only this person's own receipts are listed
)

// The receipt chosen in the list, with all its panel and sheets need.
data class DayOpen(
    val row: DayRow,
    val doc: ReceiptDoc?,
    val payments: List<ReceiptPaymentEntity>,
    val refunds: List<ReceiptEntity>,
    // what can still be given back, by line; null: only all of it at once
    val lines: List<RefundLine>?,
    val bill: Int, val bills: Int, // which bill of its order, of how many
    val cooking: Boolean, // the kitchen may still be making something of it
    val hasOrder: Boolean, // its order is on this tablet
    val phone: String?, val email: String?,
) {
    val left: Long get() = row.total - row.back
    val open: Boolean get() = row.status != ReceiptDay.Status.Cancelled
}

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class DayReceiptsViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val orders: OrderOps,
    private val tickets: TicketRepository,
    private val staff: StaffSession,
    private val approvals: Approvals,
    private val docs: com.restopos.core.data.DocBuilder,
) : ViewModel() {
    private class Day(val back: Int, val store: String, val device: String, val window: ReceiptDay.Window, val closes: List<Long>, val at: Long)
    private val day = MutableStateFlow<Day?>(null)

    val query = MutableStateFlow("")
    val filter = MutableStateFlow<String>("all") // all | Takeaway | Quick | Table | back
    private val chosen = MutableStateFlow<String?>(null)

    private val _types = MutableStateFlow<List<PaymentTypeEntity>>(emptyList())
    // the ways money goes back or a payment is corrected to: what is taken at the counter
    val types: StateFlow<List<PaymentTypeEntity>> = _types
    private val _names = MutableStateFlow<Map<String, PaymentTypeEntity>>(emptyMap())
    val names: StateFlow<Map<String, PaymentTypeEntity>> = _names
    private val _busy = MutableStateFlow(false)
    val busy: StateFlow<Boolean> = _busy

    private val HM = SimpleDateFormat("HH:mm", Locale.US)
    fun time(at: Long): String = HM.format(Date(at))

    val ui: StateFlow<DayUi> = combine(day.filterNotNull(), staff.current) { d, me -> d to me }
        .flatMapLatest { (d, me) ->
            combine(
                db.receipts().ofDay(d.store, d.device, d.window.from, d.window.to),
                db.receipts().givenBack(d.device, d.window.from, d.window.to),
            ) { all, given ->
                val everyone = staff.can("receipts.view_all")
                // whose payment it was is on the paper: read only for someone who sees their own alone
                val mine = if (everyone) all else all.filter {
                    ReceiptDay.sees(false, me?.employee?.id, me?.employee?.name, it.opened_by, docs.decode(it.receipt.doc)?.cashier)
                }
                DayUi(
                    loaded = true, back = d.back, label = label(d, all), oldest = d.back >= d.closes.size, rows = rows(d.store, mine, all),
                    money = everyone && staff.can("payments.view"), sales = all.sumOf { it.receipt.total }, given = given, own = !everyone,
                )
            }
        }.flowOn(Dispatchers.IO).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), DayUi())

    // the rows the search and the filter leave
    val shown: StateFlow<List<DayRow>> = combine(ui, query, filter) { u, q, f ->
        u.rows.filter { r ->
            (when (f) { "all" -> true; "back" -> r.status != ReceiptDay.Status.Paid; else -> r.kind.name == f }) &&
                ReceiptDay.matches(q, r.orderNo, r.table, r.number, listOf(r.order, r.waiter, r.customer))
            // customer 04 before Table 4: the first one is open beside the list
        }.sortedByDescending { r -> r.table == null && ReceiptDay.isCustomer(q, r.orderNo) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _open = MutableStateFlow<DayOpen?>(null)
    // The receipt in the panel: the one tapped, else the newest shown, so that
    // typing a customer's number is enough to have their receipt open.
    val open: StateFlow<DayOpen?> = _open

    init {
        viewModelScope.launch {
            combine(shown, chosen) { rows, id -> rows.firstOrNull { it.id == id } ?: rows.firstOrNull() }.distinctUntilChanged()
                .collectLatest { r -> _open.value = r?.let { read(it) } }
        }
    }

    // Each time the screen opens it is on today with nothing typed (the day may
    // have been closed since), unless a receipt was asked for (find).
    private var asked = false
    fun load() = viewModelScope.launch {
        val kept = asked
        asked = false
        if (!kept) { query.value = ""; filter.value = "all"; chosen.value = null }
        val all = db.ops().allPaymentTypes()
        _names.value = all.associateBy { it.id }
        _types.value = all.filter { it.is_active && it.kind !in NOT_MONEY }.sortedBy { it.sort_order }
        if (!kept) go(0)
    }

    private suspend fun closes(device: String) = db.ops().dayClosesBetween(device, 0, Long.MAX_VALUE).map { it.closed_at }

    private suspend fun go(back: Int) {
        val store = session.storeId() ?: return
        val device = session.deviceId() ?: return
        val closes = closes(device)
        val b = back.coerceIn(0, closes.size)
        day.value = Day(b, store, device, ReceiptDay.window(closes, b)!!, closes, System.currentTimeMillis())
    }

    fun step(by: Int) = viewModelScope.launch { chosen.value = null; go((day.value?.back ?: 0) + by) }
    fun today() = viewModelScope.launch { chosen.value = null; go(0) }

    // the dates a day was closed for: lit in the calendar
    fun tradedOn(): Set<LocalDate> = day.value?.closes.orEmpty().map { ReceiptDay.dateOf(it) }.toSet()
    fun pick(date: LocalDate) = viewModelScope.launch {
        val closes = day.value?.closes ?: return@launch
        chosen.value = null
        val back = ReceiptDay.backTo(closes, date)
        go(back)
        // a date nobody traded on shows the next day that was: say so
        if (back > 0 && ReceiptDay.dateOf(closes[back - 1]) != date) Toaster.say("No day was closed for ${say(date)}. This is the next one after it.")
    }

    fun choose(id: String) { chosen.value = id }

    // A receipt asked for from another screen (Reports): its day, with it
    // open. A refund opens the sale it was made on. orElse: one this list
    // does not hold (another till's, or a sale that is not on this tablet).
    fun find(id: String, orElse: () -> Unit) { asked = true; viewModelScope.launch { show(id, orElse) } }
    private suspend fun show(id: String, orElse: () -> Unit) {
        val r = db.ops().receipt(id)
        val sale = r?.refund_of?.let { db.ops().receipt(it) } ?: r
        query.value = ""; filter.value = "all"
        if (sale == null || sale.type != "sale" || sale.device_id != session.deviceId() || sale.store_id != session.storeId() || !staff.can("receipts.view_all")) {
            chosen.value = null
            go(0)
            return orElse()
        }
        chosen.value = sale.id
        go(ReceiptDay.holding(closes(session.deviceId() ?: return), sale.device_time))
    }

    private fun say(d: LocalDate) = d.format(java.time.format.DateTimeFormatter.ofPattern("EEE d MMM", if (com.restopos.core.ui.L.fr) Locale.FRANCE else Locale.UK))

    private fun label(d: Day, all: List<DayReceipt>): String {
        if (d.back > 0) return say(ReceiptDay.dateOf(d.closes[d.back - 1]))
        // a day left open since another date says since when: its receipts are not all today's
        val first = all.lastOrNull()?.receipt?.device_time?.let { ReceiptDay.dateOf(it) } ?: return "Today"
        return if (first < ReceiptDay.dateOf(d.at)) "Since ${say(first)}" else "Today"
    }

    // whole: every receipt of the day, also the ones this person does not see: a bill is 2 of 4 and an order
    // the second at its table whoever looks.
    private suspend fun rows(store: String, all: List<DayReceipt>, whole: List<DayReceipt>): List<DayRow> {
        val bills = whole.groupBy { it.receipt.ticket_id }.filterValues { it.size > 1 }.mapValues { db.receipts().billsOf(it.key) }
        val visits = ReceiptDay.visits(whole.mapNotNull { d -> d.table_id?.let { Triple(it, d.receipt.ticket_id, d.receipt.device_time) } })
        val tables = db.tables().tablesNow(store).associateBy { it.id }
        val dining = HashMap<String, com.restopos.core.database.DiningOptionEntity?>()
        val staffNames = HashMap<String, String?>()
        val customers = HashMap<String, String?>()
        return all.map { d ->
            val r = d.receipt
            val type = d.dining_id?.let { id -> dining.getOrPut(id) { db.ops().dining(id) } }
            // an order that is not on this tablet is known by what its paper said
            val paper = if (d.order_no == null && d.table_id == null) docs.decode(r.doc) else null
            val table = d.table_id?.let { tables[it]?.name ?: db.tables().table(it)?.name ?: "" }
            val orderNo = d.order_no ?: paper?.customerNo
            val kind = ReceiptDay.kind(type?.kind, table != null, orderNo)
            DayRow(
                r.id, r.ticket_id, r.number, r.device_time, r.total,
                // the paper's number alone ("05") is searched and shown as an order's is
                orderNo = orderNo?.let { if (it.all(Char::isDigit)) "C-$it" else it },
                order = when {
                    table != null -> if (table.isBlank()) "Table" else tableLabel(table)
                    d.order_name != null -> d.order_name
                    kind == ReceiptDay.Kind.Quick -> com.restopos.core.ui.L.quick
                    else -> type?.name ?: paper?.dining ?: paper?.order?.takeIf { it.isNotBlank() } ?: "Order"
                },
                table = table, kind = kind, back = d.back, status = ReceiptDay.status(r.total, d.back, d.refunds),
                waiter = d.opened_by?.let { id -> staffNames.getOrPut(id) { db.staff().employee(id)?.name } },
                customer = d.order_customer?.let { id -> customers.getOrPut(id) { db.customers().customer(id)?.name } },
                bill = bills[r.ticket_id]?.let { it.indexOf(r.id) + 1 } ?: 1, bills = bills[r.ticket_id]?.size ?: 1,
                visit = visits[r.ticket_id] ?: 0,
            )
        }
    }

    private suspend fun read(row: DayRow): DayOpen? {
        val r = db.ops().receipt(row.id) ?: return null
        val t = db.tickets().ticket(row.ticketId)
        val lines = db.tickets().allLines(row.ticketId)
        val mine = db.receipts().lines(row.id).mapNotNull { it.ticket_line_id }.toSet()
        val bills = db.receipts().billsOf(row.ticketId)
        val customer = t?.customer_id?.let { db.customers().customer(it) }
        return DayOpen(
            row, docs.decode(r.doc) ?: orders.docOf(r), db.receipts().payments(row.id), db.receipts().refundsOf(row.id), orders.refundable(row.id),
            bills.indexOf(row.id) + 1, bills.size,
            cooking = ReceiptDay.cooking(
                lines.filter { it.id in mine && it.voided_at == null }.map { l ->
                    // off its kitchen ticket, or the ticket at the pass: nobody is making it
                    val sent = l.sent_to_kitchen_at?.let { at -> runCatching { java.time.Instant.parse(at).toEpochMilli() }.getOrNull() }
                    ReceiptDay.Cooking(sent, l.kitchen_done || l.kds_id?.let { db.service().kds(it)?.bumped_at } != null)
                },
                System.currentTimeMillis(),
            ),
            hasOrder = t != null, phone = t?.phone ?: customer?.phone, email = customer?.email,
        )
    }

    // ---- what is done to one ----

    // Runs something that may need someone else's go-ahead: if it does, their
    // PIN is asked for and the same thing runs again with them behind it.
    private fun <T> run(by: StaffMember? = null, done: suspend (T) -> Unit, block: suspend (StaffMember?) -> Result<T>) {
        if (_busy.value) return
        _busy.value = true
        viewModelScope.launch {
            val out = try { block(by) } finally { _busy.value = false }
            val need = out.exceptionOrNull() as? NeedsApproval
            if (need != null && by == null) approvals.ask(need.permission, need.what) { approver -> run(approver, done, block) }
            else out.fold({ done(it) }, { Toaster.say(it.message ?: "That did not work") })
            _open.value?.let { o -> ui.value.rows.firstOrNull { it.id == o.row.id }?.let { _open.value = read(it) } }
        }
    }

    fun reprint(id: String) = run<Unit>(done = { Toaster.say("Sent to the printer") }) { by -> orders.reprint(id, by) }

    suspend fun quote(id: String, picks: Map<String, Int>): Long = orders.refundQuote(id, picks)

    fun cancel(o: DayOpen, reason: String, type: String, tellKitchen: Boolean) =
        run<ReceiptEntity>(done = { Toaster.say("${title(o.row)} cancelled · give back ${com.restopos.core.common.Money.format(it.total)}" + (names.value[type]?.name?.let { n -> " by $n" } ?: "")) }) { by ->
            orders.takeBack(o.row.id, reason, type, by, null, tellKitchen)
        }

    // Items taken off a paid order: their money goes back now, or, when
    // something is added too, it stays in the drawer until the new order is
    // paid and only the difference changes hands (EditNote).
    fun takeOff(o: DayOpen, picks: Map<String, Int>, type: String, tellKitchen: Boolean, add: Boolean, then: () -> Unit) =
        run<ReceiptEntity>(done = { back ->
            if (add) goOn(o, back.total, type, then)
            else Toaster.say("Taken off ${title(o.row).replaceFirstChar(Char::lowercase)} · give back ${com.restopos.core.common.Money.format(back.total)}" + (names.value[type]?.name?.let { n -> " by $n" } ?: ""))
        }) { by -> orders.takeBack(o.row.id, "Order changed", type, by, picks, tellKitchen, openDrawer = !add) }

    fun add(o: DayOpen, then: () -> Unit) { viewModelScope.launch { goOn(o, 0, null, then) } }

    private suspend fun goOn(o: DayOpen, credit: Long, type: String?, then: () -> Unit) {
        tickets.addTo(o.row.ticketId, today = ui.value.back == 0, credit = credit, by = type?.let { names.value[it]?.name }, byId = type).fold(
            { then() },
            { Toaster.say((if (credit > 0) "${com.restopos.core.common.Money.format(credit)} was taken off and is to be given back. " else "") + (it.message ?: "That did not work")) },
        )
    }

    fun again(o: DayOpen, then: () -> Unit) {
        if (_busy.value) return
        _busy.value = true
        viewModelScope.launch {
            val out = try { tickets.sameAgain(o.row.ticketId, o.doc?.let { db.receipts().lines(o.row.id).mapNotNull { l -> l.ticket_line_id }.toSet() }.orEmpty()) } finally { _busy.value = false }
            out.fold(
                { left -> if (left.isNotEmpty()) Toaster.say("Left off, not on the menu now: ${left.joinToString(", ")}"); then() },
                { Toaster.say(it.message) },
            )
        }
    }

    fun correct(id: String, from: String, to: String) = run<Unit>(done = { Toaster.say("Payment changed to ${names.value[to]?.name ?: "another type"}") }) { by -> orders.correctPayment(id, from, to, by) }

    suspend fun text(id: String): String? = orders.receiptText(id)

    fun title(r: DayRow): String = r.no?.let { "Order $it" } ?: r.order

    companion object {
        // never money taken at the counter: nothing goes back in it, and it is not corrected
        val NOT_MONEY = setOf("exchange", "credit_note", "deposit", "account")
    }
}
