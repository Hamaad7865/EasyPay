package com.restopos.feature.pay

import com.restopos.core.database.free
import com.restopos.core.database.left
import com.restopos.core.data.PosSettings
import androidx.compose.foundation.layout.widthIn
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.Money
import com.restopos.core.common.Scanner
import com.restopos.core.common.tableLabel
import com.restopos.core.data.Calc
import com.restopos.core.data.CreditNotes
import com.restopos.core.data.DiscountPick
import com.restopos.core.data.EditNote
import com.restopos.core.data.Exchanges
import com.restopos.core.data.ReturnRules
import com.restopos.core.data.LineInfo
import com.restopos.core.data.LoyaltyRules
import com.restopos.core.data.OrderOps
import com.restopos.core.data.PayInput
import com.restopos.core.data.StaffSession
import com.restopos.core.data.ServiceRepository
import com.restopos.core.data.TicketRepository
import com.restopos.core.database.PaymentTypeEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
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
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.VIcon
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json
import javax.inject.Inject

// What is written down of a bill being paid in shares, between two of them.
// mode: how it was being paid, equal shares or parts of any amount (amount).
@Serializable
data class KeptShare(val type: String, val paymentTypeId: String, val amount: Long, val tendered: Long? = null, val change: Long = 0, val reference: String? = null)
@Serializable
data class KeptSplit(val ticket: String, val n: Int, val shares: List<KeptShare>, val mode: String = "equal")

data class PayLine(val info: LineInfo, val picked: Boolean)
data class PaidRow(val label: String, val amount: Long)

// The sale that has just been paid in full, for the card that follows.
data class PayDone(
    val receiptId: String, val total: Long, val change: Long, val method: String,
    val kind: String, val table: String?, val phone: String?, val email: String?,
    // an exchange: what the shop gives back when the goods that came back were worth more, and how; or what stays on a credit note
    val exchange: Boolean = false, val back: Long = 0, val backBy: String? = null, val note: Long = 0,
    // put on the customer's account (0114), and what they owe on it now
    val onAccount: Long = 0, val owes: Long = 0,
    // loyalty points (0128): what the sale earned, and the customer's balance now
    val earned: Long = 0, val pointsBalance: Long? = null,
    // the order, when it was paid in parts: Print, Email and WhatsApp then give all of it
    val master: String? = null,
    // a shop: its gift receipt can be exchanged until then; null where none is offered
    val giftUntil: java.time.LocalDate? = null,
)

// A payment is taken, and the cashier is asked whether it gets a receipt: a
// part of a split check, a table's whole bill, or a bill paid in several
// payments on one receipt (shares: how many; 0 otherwise). masterOf: the
// order, when it was the last part of a split check: the master receipt
// follows the answer, whichever it is.
data class PartPaid(val receiptId: String, val what: String, val total: Long, val change: Long, val masterOf: String?, val shares: Int = 0, val printer: Boolean = true) {
    // something comes out whatever is answered
    val always: Boolean get() = masterOf != null || shares > 0
    val question: String get() = if (shares > 0) "Print a receipt for each payment?" else "Print a receipt for this payment?"
    // said under the question
    val after: String? get() = when {
        !printer -> "No receipt printer is set up on this till, so nothing will print. Add one in Settings."
        masterOf != null -> "A master receipt for the whole order prints after your answer."
        shares > 0 -> "The receipt with all $shares payments on it prints after your answer."
        else -> null
    }
}

// Loyalty points (0128), offered on Pay when the business keeps them and the
// sale names a customer who has some: the customer's name and balance, the
// most that can come off this bill, and what is used now (0: none).
data class PointsOffer(val who: String, val balance: Long, val most: Long, val used: Long)

// On account (0114), offered on Pay: the shop sells on account, the sale names
// a customer, and the person paying may. who: the customer's name; null with
// no customer on the sale (the key then says to pick one). typeId: null when
// the shop has the extra but this till has not been sent its On account type.
data class AccountOffer(val typeId: String?, val who: String?, val owes: Long, val allowed: Boolean)

data class PayUi(
    val loaded: Boolean = false,
    val gone: Boolean = false, // nothing to pay here: the order was paid or cancelled elsewhere
    val title: String = "",
    val kind: String = "counter",
    val split: String = "full", // full | equal | amount (parts of any amount) | items (one check of a split check)
    val piece: Long = 0, // by amount: the part typed for this payment; 0 is all that remains
    val check: Int? = null, // the check of a split check being paid
    val asking: PartPaid? = null, // a receipt for what was just paid?
    val checkPaid: Boolean = false, // that check is paid and others remain: back to the checks
    val n: Int = 2, // how many guests share the bill equally
    val part: Int = 1,
    val lines: List<PayLine> = emptyList(),
    val total: Long = 0, // the whole order, parts already paid included
    val paid: List<PaidRow> = emptyList(), // earlier receipts, and shares taken for this one
    val remaining: Long = 0,
    val amount: Long = 0, // what this payment is for
    val tax: Long = 0,
    val methods: List<PaymentTypeEntity> = emptyList(),
    val method: PaymentTypeEntity? = null,
    val tend: String = "", // cash received, as typed, in whole rupees
    val reference: String = "",
    val pending: Long = 0, // taken in shares and not recorded yet
    // An exchange: goods of this receipt come back and pay for the sale as far
    // as they go. Then amount is what the customer still pays, and back what
    // the shop gives back when they were worth more.
    val exchangeOf: String? = null,
    val credit: Long = 0,
    val back: Long = 0,
    // the shop's return policy (0109): with an exchange worth more than the
    // sale, shortBy is the credit the sale must reach (exchange only) and
    // noteOut what stays on a credit note (credit); both 0 otherwise
    val policy: String = "refund",
    val shortBy: Long = 0,
    val noteOut: Long = 0,
    // a shop's credit notes: the type they are spent through (null: none
    // here, or a restaurant), and whether the number is being asked for
    val noteType: PaymentTypeEntity? = null,
    val noteAsk: Boolean = false,
    // the customer on the sale, their notes that can be spent (the one that
    // ends first before the others), and the numbers of those used on this bill
    val who: String? = null,
    val notes: List<com.restopos.core.database.CreditNoteEntity> = emptyList(),
    val notesUsed: Set<String> = emptySet(),
    // a shop that sells on account (0114): the key and what it says; null: not offered
    val account: AccountOffer? = null,
    // loyalty points (0128): the key, and whether its sheet is open; null: not offered
    val points: PointsOffer? = null,
    val pointsAsk: Boolean = false,
    // this order changes one already paid (EditNote): what was taken off is
    // still in the drawer, and settles with this payment
    val edit: EditNote? = null,
    val busy: Boolean = false,
    val done: PayDone? = null,
) {
    // one payment for the whole bill: only then can what was taken off come off it
    val whole: Boolean get() = split == "full" && check == null && pending == 0L && exchangeOf == null
    val hand: EditNote.Hand? get() = edit?.takeIf { it.credit > 0 }?.hand(amount, method?.id, whole)
    val net: Boolean get() = hand?.net == true
    // What the customer hands over for this payment, and what goes back to them.
    // amount stays what the payment is recorded for.
    val due: Long get() = hand?.takeIf { it.net }?.take ?: amount
    val giveBack: Long get() = hand?.takeIf { it.net }?.back ?: 0
    // the customer's notes not used on this bill yet
    val notesLeft: List<com.restopos.core.database.CreditNoteEntity> get() = notes.filter { it.number !in notesUsed }
    val cash: Boolean get() = method?.kind == "cash"
    val tendered: Long get() = (tend.toLongOrNull() ?: 0) * 100
    val short: Boolean get() = cash && tend.isNotEmpty() && tendered < due
    val change: Long get() = if (cash && tendered > due) tendered - due else 0
}

// Payment. A bill is paid four ways. In full: one payment for everything
// that is left. Split equally: the amount due is taken in equal shares, each
// with its own payment type; the shares are kept here until they add up, and
// then go out as ONE receipt with all its payments (a receipt always settles
// its lines in full), with a printed copy for each guest. By amount: the
// same, in parts of whatever amount the cashier types (100 by cash, then the
// 75 that remain by Juice), and one printed receipt. Split check: the
// order is divided into checks on its own screen, and each check is paid here
// on a receipt of its own while the rest stays on the order.
@HiltViewModel
class PayViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val tickets: TicketRepository,
    private val orderOps: OrderOps,
    private val service: ServiceRepository,
    private val exchanges: Exchanges,
    private val creditNotes: CreditNotes,
    private val staff: StaffSession,
    // the customer displays facing this till: told when a sale is paid, for its change
    private val display: com.restopos.core.display.DisplayFeed,
) : ViewModel() {
    private val _ui = MutableStateFlow(PayUi())
    val ui: StateFlow<PayUi> = _ui

    // a credit note's slip scanned on Sell: Pay opens and uses it
    private var pendingNote: String? = null
    fun noteScanned(number: String) { pendingNote = number }

    private class Share(val type: String, val input: PayInput)
    private var shares: List<Share> = emptyList()
    private var discount: DiscountPick? = null
    // the customer's points used on this bill (0128), as chosen; 0 is none.
    // The customer displays are told each change: the bill they show is after them.
    private var points = 0L
        set(v) { field = v; display.points(ticketId, v) }
    private fun pointsPick(): DiscountPick? = points.takeIf { it > 0 }?.let { DiscountPick(type = "amount", value = it, name = "Points", points = true) }
    private var servicePct = 0
    private var calc: Map<String, Calc.Line> = emptyMap()
    private var earlier: List<PaidRow> = emptyList()
    private var earlierTotal = 0L
    private var ticketId: String? = null // the order being paid

    private val json = Json { ignoreUnknownKeys = true }

    // Leaving the screen clears what is on it, not what was written down: a
    // cashier who goes to another table between two guests finds the shares
    // again on coming back to this bill. They are only thrown away when they
    // are given back (the cashier is asked first) or recorded.
    fun reset() {
        // left without an answer: what comes out whatever is answered still does
        _ui.value.asking?.takeIf { it.always }?.let { orderOps.afterAsk(it.receiptId, false, it.masterOf, it.shares > 0) }
        shares = emptyList()
        points = 0
        _ui.value = PayUi()
    }

    fun open() = viewModelScope.launch {
        shares = emptyList()
        points = 0
        // the check of a split check this screen was opened for; read once
        val check = session.payCheck()
        session.setPayCheck(null)
        _ui.value = PayUi(check = check)
        val kept = if (check == null) kept() else null
        if (kept != null) shares = kept.shares.map { Share(it.type, PayInput(it.paymentTypeId, it.amount, it.tendered, it.change, it.reference)) }
        val mode = if (kept?.mode == "amount") "amount" else "equal"
        load(if (check != null) "items" else if (kept != null) mode else "full")
        if (kept != null) {
            val s = _ui.value
            val taken = kept.shares.sumOf { it.amount }
            if (s.gone) {
                // nothing is left on the bill to pay: the money goes back to the guests
                shares = emptyList()
                keep(kept.ticket, 0)
                show(s.copy(split = "full"))
                Toaster.say("${Money.format(taken)} was taken on this bill and nothing is left on it to pay. Give it back to the guests: ${kept.shares.joinToString(", ") { "${Money.format(it.amount)} ${it.type}" }}.")
            } else if (s.remaining <= 0) {
                // The bill came down to no more than what was taken (an item came
                // off): the money is in the drawer, so it is the receipt, and what
                // is over the bill goes back, from the last shares. Until now the
                // shares were thrown away and the cash had no receipt.
                val unpaid = s.lines.filter { !it.info.line.paid }
                val due = totalsFor(unpaid.map { it.info.line.id }).total
                val fitted = PayParts.covering(shares.map { it.input.amount }, due)
                val back = fitted.sumOf { it.second }
                val with = shares.zip(fitted).map { (sh, f) -> Share(sh.type, sh.input.copy(amount = f.first, change = sh.input.change + f.second)) }
                show(s.copy(split = mode, n = maxOf(kept.n, shares.size)))
                recordNow(_ui.value, unpaid.map { it.info.line.id }, with)
                Toaster.say("${Money.format(taken)} taken on this bill covers it now, so it is paid." + if (back > 0) " Give back ${Money.format(back)}." else "")
            } else {
                show(s.copy(split = mode, n = maxOf(kept.n, shares.size + 1)))
                Toaster.say("${Money.format(s.pending)} already taken on this bill in ${shares.size} ${if (shares.size == 1) "payment" else "payments"} · ${Money.format(_ui.value.remaining)} remaining")
            }
        }
        pendingNote?.let { pendingNote = null; useNote(it) }
    }

    fun askNote(on: Boolean) { _ui.value = _ui.value.copy(noteAsk = on) }

    // A credit note spent on this sale (0109): as much of it as is due, or
    // all that is left on it, taken as a share; the rest of the sale is paid
    // any other way. Several notes may pay for one sale; the same one again
    // takes its own place.
    fun useNote(number: String) = viewModelScope.launch { spendNote(number) }

    // The customer's notes one after the other, until the bill is covered.
    fun useNotes() = viewModelScope.launch {
        for (n in _ui.value.notesLeft) { if (_ui.value.remaining <= 0 || !spendNote(n.number)) break }
    }

    private suspend fun spendNote(number: String): Boolean {
        val type = _ui.value.noteType ?: run { Toaster.say("This till has not been sent the shop's Credit note payment type yet. Let it sync."); return false }
        if (_ui.value.exchangeOf != null) { Toaster.say("A credit note cannot pay for an exchange. Finish the exchange, then spend the note on a sale."); return false }
        val n = creditNotes.find(number)
        creditNotes.refusal(n)?.let { Toaster.say(it); _ui.value = _ui.value.copy(noteAsk = false); return false }
        // read after the note was: two taps close together each see what the other took
        val s = _ui.value
        if (s.busy || s.done != null) return false
        val (same, others) = shares.partition { it.input.paymentTypeId == type.id && it.input.reference == n!!.number }
        val amount = ReturnRules.noteCover(n!!.balance, s.remaining + same.sumOf { it.input.amount })
        if (amount <= 0) { Toaster.say("There is nothing due for the note to cover"); return false }
        shares = others + Share("Credit note ${n.number}", PayInput(type.id, amount, amount, 0, n.number, label = "Credit note ${n.number}"))
        keep(ticketId, s.n, if (s.split == "amount") "amount" else "equal")
        show(s.copy(noteAsk = false, tend = "", piece = 0))
        Toaster.say("Credit note ${n.number}: ${Money.format(amount)} of it used" + (if (n.balance > amount) " · ${Money.format(n.balance - amount)} stays on it" else " · it is used up"))
        return true
    }

    // What is written down, one entry per order: two bills can be half paid at
    // the same time (two tables each splitting), and neither loses its shares.
    private val keptSerializer = MapSerializer(String.serializer(), KeptSplit.serializer())
    private suspend fun allKept(): Map<String, KeptSplit> =
        session.splitShares()?.let { runCatching { json.decodeFromString(keptSerializer, it) }.getOrNull() } ?: emptyMap()
    private suspend fun saveKept(all: Map<String, KeptSplit>) = session.setSplitShares(if (all.isEmpty()) null else json.encodeToString(keptSerializer, all))

    // The shares written down for the order on the register, if any. Those of
    // an order that has been closed since are let go of, and the cashier is
    // told how much was taken on it: that money is in the drawer with no receipt.
    private suspend fun kept(): KeptSplit? {
        val all = allKept()
        val live = all.filter { (id, k) -> k.shares.isNotEmpty() && db.tickets().openTicket(id) != null }
        if (live.size != all.size) {
            saveKept(live)
            val lost = (all - live.keys).values.sumOf { k -> k.shares.sumOf { it.amount } }
            if (lost > 0) Toaster.say("${Money.format(lost)} was taken on a bill split between guests whose order has been closed since, and has no receipt. Give it back, or take it again on the right bill.")
        }
        return live[tickets.activeTicket()?.id]
    }

    // Writes down the shares taken so far on this order, or forgets them when there are none.
    private fun keep(ticketId: String?, n: Int, mode: String = "equal") = viewModelScope.launch {
        val id = ticketId ?: return@launch
        val now = shares.map { KeptShare(it.type, it.input.paymentTypeId, it.input.amount, it.input.tendered, it.input.change, it.input.reference) }
        saveKept(if (now.isEmpty()) allKept() - id else allKept() + (id to KeptSplit(id, n, now, mode)))
    }

    private fun totalsFor(ids: Collection<String>, withPoints: Boolean = true): Calc.Totals {
        val d = discount
        return Calc.totalsRounded(
            calc.filterKeys { ids.contains(it) }.values.toList(),
            listOfNotNull(
                d?.let { Calc.Discount(if (it.type == "percent") it.value.toInt() else null, it.value) },
                // the customer's points (0128) after every other discount, as the till records them
                points.takeIf { withPoints && it > 0 }?.let { Calc.Discount(null, it) },
            ), servicePct,
        )
    }

    // Loyalty points (0128): offered on a whole bill (not a check of a split
    // check, nor an exchange) of a business that keeps them, whose sale names
    // a customer with points, before any payment is taken on it.
    private suspend fun pointsOffer(t: com.restopos.core.database.TicketEntity, settings: PosSettings, check: Int?, exchange: Boolean): PointsOffer? {
        if (!settings.loyalty || check != null || exchange) { points = 0; return null }
        val c = t.customer_id?.let { db.customers().customer(it) } ?: run { points = 0; return null }
        val before = totalsFor(calc.keys, withPoints = false)
        val most = LoyaltyRules.most(c.points, before.subtotal - before.discount)
        points = points.coerceIn(0, most)
        if (most <= 0 && points == 0L) return null
        return PointsOffer(c.name, c.points, most, points)
    }

    fun askPoints(on: Boolean) {
        val s = _ui.value
        if (on && shares.isNotEmpty()) { Toaster.say("Points are used before any payment is taken. Give back what was taken to use them."); return }
        _ui.value = s.copy(pointsAsk = on && s.points != null)
    }

    // As much of the customer's points as the cashier chose, at most what the
    // bill comes to before them; 0 takes them off the bill.
    fun usePoints(amount: Long) {
        val s = _ui.value
        val o = s.points ?: return
        if (s.busy || s.done != null) return
        if (shares.isNotEmpty()) { Toaster.say("Points are used before any payment is taken. Give back what was taken to use them."); return }
        points = amount.coerceIn(0, o.most)
        show(s.copy(points = o.copy(used = points), pointsAsk = false, tend = "", piece = 0))
        Toaster.say(if (points > 0) "${Money.format(points)} of ${o.who}'s points come off the bill" else "Points taken off the bill")
    }

    private suspend fun load(split: String? = null) {
        val t = tickets.activeTicket()
        ticketId = t?.id
        if (t == null) { _ui.value = _ui.value.copy(loaded = true, gone = true); return }
        val all = service.describe(db.tickets().lines(t.id).first())
        val unpaid = all.filter { !it.line.paid }
        val taxes = HashMap<String, MutableList<Calc.TaxRate>>()
        unpaid.map { it.line.id }.chunked(800).forEach { ids -> db.service().taxesOf(ids).forEach { taxes.getOrPut(it.line_id) { ArrayList() }.add(Calc.TaxRate(it.rate_bp, it.type)) } }
        calc = unpaid.associate { it.line.id to Calc.Line(it.amount, taxes[it.line.id].orEmpty()) }
        discount = tickets.pendingDiscount()
        servicePct = service.servicePct(t)
        val types = db.ops().allPaymentTypes().associateBy { it.id }
        val before = db.service().paymentsForTicket(t.id)
        earlier = before.map { PaidRow(types[it.payment_type_id]?.name ?: "Paid", it.amount) }
        earlierTotal = db.receipts().paidForTicket(t.id)
        val table = t.table_id?.let { db.tables().table(it) }
        val type = t.dining_option_id?.let { db.ops().dining(it) }
        val kind = type?.kind ?: if (table != null) "dine" else "counter"
        val methods = db.catalog().paymentTypes().first()
        val cur = _ui.value
        // An exchange is settled on the whole sale, in one go. A sale that
        // already has payments taken on it cannot carry one.
        if (shares.isNotEmpty() && exchanges.of(t.id) != null) {
            exchanges.cancel(t.id)
            Toaster.say("Payments were already taken on this sale, so the exchange was dropped. Nothing was refunded: start it again from the receipt.")
        }
        val ex = if (cur.check == null) exchanges.of(t.id) else null
        // One check of a split check: an amount off the bill comes off the
        // first check that has something on it, which is where the split
        // screen and the printed checks show it. Paying another check first
        // does not take it.
        if (cur.check != null && discount?.type == "amount" && cur.check != unpaid.minOfOrNull { it.line.check_no }) discount = null
        val settings = PosSettings.parse(db.ops().settings())
        val title = (if (table != null) "${tableLabel(table.name)} · ${t.covers ?: 1} ${L.covers}"
        else listOfNotNull(if (kind == "counter") (if (settings.retail) "Sale" else L.quick) else type?.name, t.order_no, t.name).joinToString(" ")) + (cur.check?.let { " · Check $it" } ?: "")
        val edit = tickets.edit.first()
        show(cur.copy(
            edit = edit,
            loaded = true, gone = unpaid.isEmpty(), title = title, kind = kind,
            split = if (ex != null) "full" else split ?: cur.split, n = if (cur.loaded) cur.n else maxOf(2, t.covers ?: 2),
            exchangeOf = ex?.number, credit = ex?.credit ?: 0, policy = if (ex?.gift != null) com.restopos.core.data.GiftReceipts.policy(settings.returns) else settings.returns,
            noteType = if (settings.retail) db.notes().paymentType() else null,
            who = t.customer_id?.let { db.customers().customer(it)?.name },
            notes = if (settings.retail) t.customer_id?.let { creditNotes.usable(it) }.orEmpty() else emptyList(),
            account = if (settings.accounts) {
                val c = t.customer_id?.let { db.customers().customer(it) }
                AccountOffer(db.accounts().paymentType()?.id, c?.name, c?.let { db.accounts().balance(it.id) } ?: 0, staff.can("sale.on_account"))
            } else null,
            points = pointsOffer(t, settings, cur.check, ex != null),
            // one check of a split check: its lines, and only they
            lines = all.filter { cur.check == null || (it.line.check_no == cur.check && !it.line.paid) }.map { PayLine(it, cur.check != null) },
            methods = methods, method = cur.method?.let { m -> methods.firstOrNull { it.id == m.id } }
                // the way the money of an edit went back, so that the difference is what opens
                ?: edit?.byId?.let { id -> methods.firstOrNull { it.id == id } } ?: methods.firstOrNull(),
            tend = "", reference = "", busy = false,
        ))
        if (cur.check == null && ex == null) depositShare(unpaid.map { it.line })
    }

    // A collection (0113): the deposit its lines come from pays first, by
    // itself, as much as is free on it and at most what the bill comes to.
    // It is a share like a credit note's, naming the deposit; the rest of the
    // bill is paid any other way. Taken once: it is there already after a
    // part payment.
    private suspend fun depositShare(lines: List<com.restopos.core.database.TicketLineEntity>) {
        val lid = lines.firstNotNullOfOrNull { it.deposit_line_id } ?: return
        val d = db.deposits().line(lid)?.let { db.deposits().deposit(it.deposit_id) } ?: return
        val type = db.deposits().paymentType() ?: run { Toaster.say("This till has not been sent the shop's Deposit payment type yet. Let it sync."); return }
        if (shares.any { it.input.paymentTypeId == type.id }) return
        val s = _ui.value
        val amount = com.restopos.core.data.DepositRules.cover(d.free, s.remaining)
        if (amount <= 0) return
        shares = shares + Share("Deposit ${d.number}", PayInput(type.id, amount, amount, 0, d.number, label = "Deposit ${d.number}"))
        keep(ticketId, s.n, if (s.split == "amount") "amount" else "equal")
        show(s.copy(tend = "", piece = 0))
    }

    // On account (0114): this payment (all that remains, or the part typed)
    // goes on the customer's account. With nothing left after it the sale is
    // recorded; otherwise the rest is paid any other way.
    fun onAccount() {
        val s = _ui.value
        val a = s.account ?: return
        if (s.busy || s.done != null || s.exchangeOf != null || s.check != null) return
        val typeId = a.typeId ?: run { Toaster.say("This till has not been sent the shop's On account payment type yet. Let it sync (a tablet working alone: Settings, Support, Get changes from EasyPay)."); return }
        if (a.who == null) { Toaster.say("Pick the customer first: a sale on account goes on someone's account"); return }
        if (!a.allowed) { Toaster.say("You are not allowed to sell on account"); return }
        if (shares.any { it.input.paymentTypeId == typeId }) { Toaster.say("Part of this sale is on account already"); return }
        val amount = s.amount
        if (amount <= 0) { Toaster.say("There is nothing to put on account"); return }
        val unpaid = s.lines.filter { !it.info.line.paid }
        val all = shares + Share("On account", PayInput(typeId, amount, null, 0, null, label = "On account"))
        if (amount < s.remaining) {
            shares = all
            keep(ticketId, s.n, if (s.split == "amount") "amount" else "equal")
            Toaster.say("${Money.format(amount)} on ${a.who}'s account · ${Money.format(s.remaining - amount)} remaining")
            show(s.copy(tend = "", reference = "", piece = 0))
            return
        }
        record(s, unpaid.map { it.info.line.id }, all)
    }

    // works out what this payment is for, from how the bill is being split
    private fun show(s: PayUi) {
        val unpaid = s.lines.filter { !it.info.line.paid }.map { it.info.line.id }
        val all = totalsFor(unpaid)
        val taken = shares.sumOf { it.input.amount }
        val remaining = (all.total - taken).coerceAtLeast(0)
        val picked = if (s.split == "items") totalsFor(s.lines.filter { it.picked && !it.info.line.paid }.map { it.info.line.id }).total else 0
        val amount = PayParts.amount(s.split, remaining, s.n - shares.size, picked, s.piece)
        // an exchange: what the shop's policy does with goods worth more than the sale (0109)
        val state = if (s.exchangeOf != null) ReturnRules.payState(s.policy, remaining, s.credit) else null
        _ui.value = s.copy(
            total = earlierTotal + all.total, remaining = remaining, tax = all.tax,
            amount = when (state) { null -> amount; is ReturnRules.PayState.Pay -> state.amount; else -> 0 },
            back = (state as? ReturnRules.PayState.Back)?.amount ?: 0,
            shortBy = (state as? ReturnRules.PayState.Short)?.needed ?: 0,
            noteOut = (state as? ReturnRules.PayState.Note)?.amount ?: 0,
            paid = earlier + shares.map { PaidRow(it.type, it.input.amount) },
            notesUsed = s.noteType?.let { t -> shares.filter { it.input.paymentTypeId == t.id }.mapNotNull { it.input.reference }.toSet() } ?: emptySet(),
            pending = taken, part = (shares.size + 1).coerceAtMost(s.n), piece = PayParts.piece(s.piece, remaining),
        )
    }

    fun split(mode: String) {
        val s = _ui.value
        if (s.check != null || s.exchangeOf != null) return
        show(s.copy(split = mode, tend = "", piece = 0))
    }

    // By amount: the part typed for this payment. Nothing, or as much as
    // remains, is all that remains.
    fun piece(cents: Long) {
        val s = _ui.value
        if (s.split == "amount") show(s.copy(piece = cents, tend = ""))
    }

    // Split check is its own screen; it cannot be opened with shares in hand.
    fun maySplit(): Boolean {
        if (shares.isNotEmpty()) { Toaster.say("Part of this bill is already taken. Finish it first, or give it back to start again."); return false }
        return true
    }

    fun guests(by: Int) { val s = _ui.value; show(s.copy(n = (s.n + by).coerceIn(maxOf(2, shares.size + 1), 20), tend = "")) }

    fun method(m: PaymentTypeEntity) { _ui.value = _ui.value.copy(method = m, tend = "", reference = "") }
    fun reference(v: String) { _ui.value = _ui.value.copy(reference = v.take(64)) }

    fun key(k: String) {
        val t = _ui.value.tend
        val next = (if (k == "del") t.dropLast(1) else (t + k).take(7)).trimStart('0')
        _ui.value = _ui.value.copy(tend = next)
    }

    // a note that covers it: the exact amount, or the next round one up
    fun tender(cents: Long) { _ui.value = _ui.value.copy(tend = ((cents + 99) / 100).toString()) }

    // The shares taken so far are given back and the bill starts again.
    fun giveBack() {
        shares = emptyList(); keep(ticketId, 0); show(_ui.value.copy(tend = ""))
        // a collection's deposit is not money taken at the counter: it stays on the bill
        viewModelScope.launch { tickets.activeTicket()?.let { t -> depositShare(db.tickets().lines(t.id).first().filter { !it.paid && it.voided_at == null }) } }
    }

    fun charge() {
        val s = _ui.value
        if (s.busy || s.done != null) return
        val unpaid = s.lines.filter { !it.info.line.paid }
        if (unpaid.isEmpty()) return
        val covered = if (s.split == "items") unpaid.filter { it.picked } else unpaid
        if (covered.isEmpty()) { Toaster.say("There is nothing on this check"); return }
        if (s.exchangeOf != null) { exchange(s, unpaid.map { it.info.line.id }); return }
        val amount = s.amount
        // a bill that comes to nothing (fully discounted) is closed with no payment
        if (amount <= 0 && shares.isEmpty()) { record(s, covered.map { it.info.line.id }, emptyList()); return }
        val m = s.method ?: run { Toaster.say("Pick how it is paid"); return }
        val input = if (m.kind == "cash") {
            val got = if (s.tend.isEmpty()) s.due else s.tendered
            if (got < s.due) { Toaster.say("Tendered amount is below ${Money.format(s.due)}"); return }
            val (given, change) = s.edit?.takeIf { s.net }?.counted(amount, got) ?: (got to got - amount)
            PayInput(m.id, amount, given, change, null)
        } else {
            PayInput(m.id, amount, amount, 0, s.reference.ifBlank { null })
        }
        if (s.split == "items") { record(s, covered.map { it.info.line.id }, listOf(Share(m.name, input))); return }
        val all = shares + Share(m.name, input)
        if (amount < s.remaining) {
            // more to come: keep the share (written down, so a tablet that
            // stops here still knows of it), ask for the next
            shares = all
            keep(ticketId, s.n, if (s.split == "amount") "amount" else "equal")
            Toaster.say("${Money.format(amount)} paid · ${Money.format(s.remaining - amount)} remaining" + if (input.change > 0) " · change ${Money.format(input.change)}" else "")
            show(s.copy(tend = "", reference = "", piece = 0))
            return
        }
        record(s, covered.map { it.info.line.id }, all)
    }

    // Fast, beside Pay on the sell and order screens: the whole bill paid in
    // cash, the exact amount, without this screen. It is recorded as Charge
    // records it (the receipt prints, the drawer opens, what the kitchen has
    // not had goes to it), and onPaid goes on as the card after a payment
    // does. A bill this screen would have to ask about first (shares already
    // taken on it, an exchange, no cash payment type) opens the screen instead.
    private var fasting = false
    fun fast(onScreen: () -> Unit, onPaid: (kind: String) -> Unit) = viewModelScope.launch {
        if (fasting || _ui.value.busy) return@launch
        fasting = true
        try {
            reset()
            if (kept() != null) { onScreen(); return@launch }
            load("full")
            val s = _ui.value
            if (s.gone) { reset(); Toaster.say("There is nothing to pay on this sale"); return@launch }
            val cash = s.methods.firstOrNull { it.kind == "cash" }
            // a collection's deposit pays first, on the screen (0113)
            // an edited order: what was taken off settles with it, on the screen
            if (s.exchangeOf != null || cash == null || shares.isNotEmpty() || (s.edit?.credit ?: 0) > 0) { reset(); onScreen(); return@launch }
            val covered = s.lines.filter { !it.info.line.paid }.map { it.info.line.id }
            // a bill that comes to nothing is closed with no payment, as Charge closes it
            val with = if (s.amount > 0) listOf(Share(cash.name, PayInput(cash.id, s.amount, s.amount, 0, null))) else emptyList()
            recordNow(s.copy(method = cash, tend = ""), covered, with, ask = false)
            val done = _ui.value.done
            reset()
            if (done != null) {
                Toaster.say("${Money.format(done.total)} paid · ${done.method}")
                onPaid(done.kind)
            }
        } finally {
            fasting = false
        }
    }

    // An exchange: the goods that come back pay for the sale as far as they go.
    // The payment type picked is for the difference, whichever way it goes.
    private fun exchange(s: PayUi, covered: List<String>) {
        val m = s.method
        if (s.shortBy > 0) { Toaster.say("Pick something worth at least ${Money.format(s.shortBy)}. This shop does not refund."); return }
        if ((s.amount > 0 || s.back > 0) && m == null) { Toaster.say(if (s.back > 0) "Pick how the difference is given back" else "Pick how it is paid"); return }
        val difference = if (s.amount > 0 && m != null) {
            if (m.kind == "cash") {
                val got = if (s.tend.isEmpty()) s.amount else s.tendered
                if (got < s.amount) { Toaster.say("Tendered amount is below ${Money.format(s.amount)}"); return }
                PayInput(m.id, s.amount, got, got - s.amount, null)
            } else {
                PayInput(m.id, s.amount, s.amount, 0, s.reference.ifBlank { null })
            }
        } else null
        viewModelScope.launch {
            _ui.value = s.copy(busy = true)
            val t = tickets.activeTicket()
            exchanges.complete(s.remaining, difference, m?.id?.takeIf { s.back > 0 }, listOfNotNull(discount), servicePct, covered).fold(
                onSuccess = { (refund, sale) ->
                    orderOps.afterExchange(refund, sale)
                    session.setPendingDiscount(null)
                    val customer = t?.customer_id?.let { db.customers().customer(it) }
                    _ui.value = _ui.value.copy(busy = false, done = PayDone(
                        sale.id, sale.total, difference?.change ?: 0,
                        listOfNotNull("returned goods", m?.name?.takeIf { s.amount > 0 }).joinToString(" and "),
                        s.kind, null, t?.phone ?: customer?.phone, customer?.email,
                        exchange = true, back = s.back, backBy = m?.name?.takeIf { s.back > 0 }, note = s.noteOut, giftUntil = giftUntil(sale.device_time),
                    ))
                },
                onFailure = { _ui.value = s.copy(busy = false); Toaster.say(it.message) },
            )
        }
    }

    private fun record(s: PayUi, covered: List<String>, with: List<Share>) = viewModelScope.launch { recordNow(s, covered, with) }

    // Yes or no to a receipt for what was just paid; then back to the checks, or the card of a paid order.
    fun answer(print: Boolean) {
        val s = _ui.value
        val a = s.asking ?: return
        orderOps.afterAsk(a.receiptId, print, a.masterOf, a.shares > 0)
        _ui.value = s.copy(asking = null, checkPaid = s.check != null && s.done == null)
    }

    // ask: false for Fast, which goes on with no screen to ask on
    private suspend fun recordNow(s: PayUi, covered: List<String>, with: List<Share>, ask: Boolean = true) {
        _ui.value = s.copy(busy = true)
        val t = tickets.activeTicket()
        val payments = with.map { it.input }.filter { it.amount > 0 }
        val change = with.sumOf { it.input.change }
        tickets.pay(payments, listOfNotNull(discount, pointsPick()), servicePct, covered).fold(
            onSuccess = { receipt ->
                shares = emptyList()
                points = 0
                keep(ticketId, 0)
                // what was taken off an order that is being changed: settled now, one way or the other
                val edit = s.edit?.takeIf { it.credit > 0 }
                val hand = edit?.hand(receipt.total, with.singleOrNull()?.input?.paymentTypeId, s.whole)
                val back = hand?.back ?: 0
                ticketId?.let { session.dropEdit(it) }
                val opens = back > 0 && db.ops().allPaymentTypes().any { it.id == edit?.byId && it.opens_drawer }
                val closed = tickets.activeTicket() == null
                // an order paid on more than one receipt: a split check
                val bills = t?.let { db.receipts().billsOf(it.id).size } ?: 1
                val master = t?.id?.takeIf { closed && bills >= 2 }
                val perGuest = s.split == "equal" && with.size >= 2
                // a sale at the counter paid in one go prints with no question, as it did
                val shares = if (s.split == "equal" || s.split == "amount") payments.size.takeIf { it >= 2 } ?: 0 else 0
                val what = s.check?.let { "Check $it" } ?: if (bills >= 2) "The rest of the order" else t?.table_id?.let { db.tables().table(it)?.name }?.let { tableLabel(it) } ?: "Bill"
                val asking = if (ask && (!closed || bills >= 2 || shares > 0 || t?.table_id != null))
                    PartPaid(receipt.id, what, receipt.total, change, master, shares, orderOps.canPrint()) else null
                orderOps.afterPay(receipt, perGuest, openDrawer = opens, print = asking == null, masterOf = master.takeIf { asking == null })
                if (closed) {
                    session.setPendingDiscount(null)
                    // a takeaway paid when it is handed over has been collected
                    if (t?.stage == "ready") tickets.setStage(t.id, "done")
                    val customer = t?.customer_id?.let { db.customers().customer(it) }
                    val onAcc = with.filter { it.input.paymentTypeId == s.account?.typeId }.sumOf { it.input.amount }
                    display.paid(earlierTotal + receipt.total, change + if (hand?.net == true) back else 0)
                    _ui.value = _ui.value.copy(busy = false, asking = asking, done = PayDone(
                        receipt.id, earlierTotal + receipt.total, change,
                        with.filter { it.input.amount > 0 }.let { real ->
                            if (real.size > 1) "${real.size} payments"
                            else if (edit != null && hand?.net == true && real.isNotEmpty()) if (hand.take > 0) "${Money.format(edit.credit)} from ${edit.order}, ${Money.format(hand.take)} ${real.first().type}" else "paid from ${edit.order}"
                            else real.firstOrNull()?.type ?: "No charge"
                        },
                        s.kind, t?.table_id?.let { db.tables().table(it)?.name }, t?.phone ?: customer?.phone, customer?.email,
                        back = back, backBy = edit?.by?.takeIf { back > 0 },
                        onAccount = onAcc, owes = if (onAcc > 0 && customer != null) db.accounts().balance(customer.id) else 0,
                        earned = receipt.points_earned, pointsBalance = customer?.takeIf { s.points != null || receipt.points_earned > 0 }?.points,
                        master = master, giftUntil = if (master == null) giftUntil(receipt.device_time) else null,
                    ))
                } else {
                    // an amount discount is given once, not on every guest's receipt
                    if (discount?.type == "amount") session.setPendingDiscount(null)
                    if (back > 0) Toaster.say("Give back ${Money.format(back)}" + (edit?.by?.let { " by $it" } ?: "") + ", taken off ${edit?.order}")
                    if (s.check != null) {
                        _ui.value = _ui.value.copy(busy = false, asking = asking, checkPaid = asking == null)
                        return@fold
                    }
                    load()
                    _ui.value = _ui.value.copy(asking = asking)
                    Toaster.say("${Money.format(receipt.total)} paid · ${Money.format(_ui.value.remaining)} remaining" + if (change > 0) " · change ${Money.format(change)}" else "")
                }
            },
            onFailure = { _ui.value = s.copy(busy = false); Toaster.say(it.message) },
        )
    }

    fun printCopy(d: PayDone) = viewModelScope.launch {
        (if (d.master != null) orderOps.printMaster(d.master) else orderOps.printCopy(d.receiptId)).fold({ Toaster.say("Receipt sent to printer") }, { Toaster.say(it.message) })
    }

    private suspend fun giftUntil(soldAt: Long): java.time.LocalDate? =
        com.restopos.core.data.GiftReceipts.until(soldAt, PosSettings.parse(db.ops().settings()))
    suspend fun giftable(d: PayDone) = orderOps.giftable(d.receiptId)
    fun printGift(d: PayDone, picks: Map<String, Int>?) = viewModelScope.launch {
        orderOps.printGift(d.receiptId, picks).fold({ Toaster.say("Gift receipt sent to printer") }, { Toaster.say(it.message) })
    }

    suspend fun receiptText(d: PayDone): String? = if (d.master != null) orderOps.masterText(d.master) else orderOps.receiptText(d.receiptId)
}

// Hands the receipt to the tablet's own mail or message app. Nothing is sent
// from here: the cashier sees it leave in that app.
internal fun share(context: Context, text: String, subject: String, to: String?, whatsapp: Boolean): String? {
    val intents = ArrayList<Intent>()
    if (whatsapp) {
        val digits = to?.filter { it.isDigit() }.orEmpty()
        if (digits.length >= 7) intents += Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/$digits?text=" + Uri.encode(text))).setPackage("com.whatsapp")
        intents += Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).setPackage("com.whatsapp")
    } else {
        intents += Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + (to ?: ""))).putExtra(Intent.EXTRA_SUBJECT, subject).putExtra(Intent.EXTRA_TEXT, text)
    }
    for (i in intents) {
        if (runCatching { context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess) return null
    }
    return if (whatsapp) "WhatsApp is not on this tablet" else "There is no e-mail app on this tablet"
}

private fun sub(kind: String): String = when (kind) {
    "cash" -> "Notes & coins"; "card" -> "Visa · Mastercard"; "wallet" -> "Mobile wallet"; "qr" -> "Scan to pay"; else -> "Recorded by hand"
}

private fun how(m: PaymentTypeEntity, amount: Long): String = when (m.kind) {
    "card" -> "Take ${Money.format(amount)} on the card terminal. When it is approved, press Charge to record it."
    "wallet" -> "Ask the customer to send ${Money.format(amount)} with ${m.name}. When it has arrived, press Charge to record it."
    "qr" -> "The customer scans the ${m.name} code and pays ${Money.format(amount)}. When it has arrived, press Charge to record it."
    else -> "Record ${Money.format(amount)} paid by ${m.name} once it has been received."
}

// Paid (PartPaid): a receipt for it, yes or no. It waits for
// one of the two; tapping beside it is no answer.
@Composable
internal fun AskReceipt(p: PartPaid, onAnswer: (Boolean) -> Unit) {
    Sheet(onDismiss = {}, width = 520.dp) {
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            T("${p.what} paid", 24.sp, 800, spacing = (-0.4).sp)
            T(Money.format(p.total), 15.sp, 700, V.Text2)
        }
        if (p.change > 0) {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.GreenWash).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T("Give change", 14.sp, 700, V.Dim)
                T(Money.format(p.change), 44.sp, 800, V.GreenText, spacing = (-1.5).sp)
            }
        }
        T(p.question, 17.sp, 700)
        p.after?.let { T(it, 14.sp, 600, V.Text2, lines = 2) }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            VBtn("No", Modifier.weight(1f), height = 64.dp, radius = 14.dp, size = 17.sp) { onAnswer(false) }
            VBtn("Yes, print", Modifier.weight(1f), V.Blue, Color.White, 64.dp, 14.dp, 17.sp, 800) { onAnswer(true) }
        }
    }
}

@Composable
fun PayScreen(vm: PayViewModel, onBack: () -> Unit, onSplit: () -> Unit, onFinish: (kind: String) -> Unit) {
    val ui by vm.ui.collectAsState()
    var leaving by remember { mutableStateOf(false) }
    var typing by remember { mutableStateOf(false) } // by amount: the pad the part is typed on
    LaunchedEffect(Unit) { vm.open() }
    DisposableEffect(Unit) { onDispose { vm.reset() } }
    // one check of a split check is paid and others are not: back to the checks
    LaunchedEffect(ui.checkPaid) { if (ui.checkPaid) onSplit() }
    // someone else paid or cancelled this order: there is nothing to do here
    LaunchedEffect(ui.gone, ui.done) { if (ui.loaded && ui.gone && ui.done == null) onBack() }
    val back = { if (ui.pending > 0) leaving = true else if (ui.check != null) onSplit() else onBack() }
    BackHandler(enabled = ui.done == null) { back() }

    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize()) {
        ui.edit?.let { com.restopos.feature.main.EditStrip(it.atPay(ui.amount, ui.method?.id, ui.whole)) }
        Row(Modifier.weight(1f).fillMaxWidth()) {
            Column(Modifier.width(390.dp).fillMaxHeight().background(V.Panel).drawBehind { drawRect(V.Stroke, Offset(size.width - 1.dp.toPx(), 0f), Size(1.dp.toPx(), size.height)) }) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        IconKey(VI.Back, tint = V.Text, width = 2.2f, onClick = back)
                        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            T("PAYMENT", 12.sp, 700, V.Text2, spacing = 1.sp)
                            T(ui.title, 19.sp, 800)
                        }
                    }
                    if (ui.check == null && ui.exchangeOf == null) {
                        Seg(
                            listOf(
                                SegOption("Full bill", ui.split == "full") { vm.split("full") },
                                SegOption("Equally", ui.split == "equal") { vm.split("equal") },
                                // parts of any amount: the pad opens for the first one
                                SegOption("By amount", ui.split == "amount") { vm.split("amount"); typing = true },
                                SegOption("Split check", false) { if (vm.maySplit()) onSplit() },
                            ),
                            Modifier.fillMaxWidth(), V.Well, 44.dp, 12.dp, fill = true, size = 13.sp,
                        )
                    }
                    if (ui.split == "amount") {
                        Row(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Well).clickable { typing = true }.padding(horizontal = 14.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                T("${Money.format(ui.amount)} now", 15.sp, 800)
                                T(if (ui.amount < ui.remaining) "${Money.format(ui.remaining - ui.amount)} after it, another way" else "All that remains", 13.sp, 700, V.BlueText)
                            }
                            VBtn("Amount", height = 44.dp, size = 14.sp, pad = 14.dp) { typing = true }
                        }
                    }
                    if (ui.split == "equal") {
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Well).padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                            Stepper(ui.n.toString(), key = 44.dp, well = Color.Transparent, width = 40.dp, big = 20.sp, onDown = { vm.guests(-1) }, onUp = { vm.guests(1) })
                            Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                                T("${Money.format(Money.share(ui.remaining + ui.pending, ui.n))} each", 15.sp, 800)
                                T("Part ${ui.part} of ${ui.n}", 13.sp, 700, V.BlueText)
                            }
                        }
                    }
                    if (ui.check != null) T("This check only. The rest of the order stays open.", 14.sp, 700, V.BlueText)
                    ui.exchangeOf?.let { T("Exchange. What comes back from $it pays for this sale as far as it goes.", 14.sp, 700, V.BlueText, lines = 3) }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(V.Stroke))
                LazyColumn(Modifier.weight(1f).fillMaxWidth().padding(vertical = 4.dp)) {
                    items(ui.lines, key = { it.info.line.id }) { l ->
                        val paid = l.info.line.paid
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp, vertical = 11.dp),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            T(com.restopos.core.print.Docs.qty(l.info.line.qty), 15.sp, 800, if (paid) V.Off else V.Text, Modifier.widthIn(min = 26.dp), strike = paid)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                T(l.info.line.name_snapshot, 15.sp, 600, if (paid) V.Off else V.Text, lines = 2, strike = paid)
                                if (l.info.detail.isNotEmpty()) T(l.info.detail, 13.sp, 500, V.Text2, lines = 2)
                            }
                            T(Money.format(l.info.amount), 15.sp, 700, if (paid) V.Off else V.Text, strike = paid)
                        }
                    }
                }
                Box(Modifier.fillMaxWidth().height(1.dp).background(V.Stroke))
                Column(Modifier.fillMaxWidth().background(V.PanelFoot).padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                    Row { T(L.total, 15.sp, 600, V.Dim); Gap(); T(Money.format(ui.total), 15.sp, 800, V.Dim) }
                    ui.paid.forEach { p -> Row { T("Paid · ${p.label}", 14.sp, 700, V.GreenText); Gap(); T("− ${Money.format(p.amount)}", 14.sp, 700, V.GreenText) } }
                    ui.exchangeOf?.let { Row { T("Returned · $it", 14.sp, 700, V.GreenText); Gap(); T("− ${Money.format(ui.credit)}", 14.sp, 700, V.GreenText) } }
                    ui.edit?.takeIf { ui.net }?.let { e -> Row { T("Taken off · ${e.order}", 14.sp, 700, V.GreenText); Gap(); T("− ${Money.format(e.credit)}", 14.sp, 700, V.GreenText) } }
                    Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.Bottom) {
                        T(when { ui.giveBack > 0 -> "To give back"; ui.net -> "To pay"; ui.exchangeOf == null -> "Remaining"; ui.back > 0 -> "To give back"; ui.noteOut > 0 -> "On a credit note"; ui.shortBy > 0 -> "Still to add"; else -> "To pay" }, 16.sp, 700)
                        Gap()
                        T(Money.format(when { ui.giveBack > 0 -> ui.giveBack; ui.net -> ui.due; ui.exchangeOf == null -> ui.remaining; ui.back > 0 -> ui.back; ui.noteOut > 0 -> ui.noteOut; ui.shortBy > 0 -> ui.shortBy - ui.remaining; else -> ui.amount }), 26.sp, 800, spacing = (-0.5).sp)
                    }
                    // the tax is the whole new order's, not the difference's
                    Row { T(if (ui.net) "Tax in the total" else L.t("of which tax", "dont taxes", "ladan tax"), 13.sp, 600, V.Text3); Gap(); T(Money.format(ui.tax), 13.sp, 600, V.Text3) }
                }
            }
            // How tall this side is decides how it is drawn (PayFit): on a tablet
            // that is not tall, what is above and below the keypad's row is
            // drawn lower, so that the row has room for what it holds.
            BoxWithConstraints(Modifier.weight(1f).fillMaxHeight()) {
            val short = PayFit.short(maxHeight.value)
            Column(Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = if (short) 12.dp else 20.dp), verticalArrangement = Arrangement.spacedBy(if (short) 10.dp else 18.dp)) {
                val what = when { ui.back > 0 || ui.giveBack > 0 -> "AMOUNT TO GIVE BACK"; ui.noteOut > 0 -> "ON A CREDIT NOTE"; ui.shortBy > 0 -> "THE SALE MUST REACH"; else -> "AMOUNT TO CHARGE" }
                val figure = Money.format(when { ui.back > 0 -> ui.back; ui.giveBack > 0 -> ui.giveBack; ui.noteOut > 0 -> ui.noteOut; ui.shortBy > 0 -> ui.shortBy; else -> ui.due })
                if (short) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        T(what, 13.sp, 700, V.Text2, spacing = 1.sp)
                        Gap()
                        T(figure, 38.sp, 800, spacing = (-1.2).sp)
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        T(what, 13.sp, 700, V.Text2, spacing = 1.sp)
                        T(figure, 56.sp, 800, spacing = (-2).sp)
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(if (short) 8.dp else 10.dp)) {
                    ui.methods.chunked(5).forEach { row ->
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            row.forEach { m ->
                                val on = ui.method?.id == m.id
                                Column(
                                    Modifier.weight(1f).height(if (short) 58.dp else if (ui.methods.size > 5) 66.dp else 80.dp).clip(RoundedCornerShape(12.dp)).background(if (on) V.On else V.Key2)
                                        .clickable { vm.method(m) }.padding(horizontal = 14.dp),
                                    verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
                                ) {
                                    T(m.name, 17.sp, 800, if (on) V.OnText else V.Text)
                                    T(sub(m.kind), 12.sp, 600, if (on) V.OnSub else V.Text2)
                                }
                            }
                            repeat(5 - row.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                    // a shop's credit note, by its number: a share of the bill, the rest paid any other way (0109)
                    if (ui.noteType != null && ui.exchangeOf == null && ui.check == null) {
                        Row(
                            Modifier.fillMaxWidth().height(if (short) 50.dp else 56.dp).clip(RoundedCornerShape(12.dp)).background(V.BlueWash).clickable { vm.askNote(true) }.padding(horizontal = 14.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            VIcon(VI.Receipt, 20.dp, V.BlueSoft)
                            T("Credit note", 16.sp, 800, V.BlueSoft)
                            val left = ui.notesLeft
                            if (left.isEmpty()) T(if (ui.notes.isEmpty()) "Scan the slip, or type its number" else "All of ${ui.who ?: "the customer"}'s notes are used here", 13.sp, 600, V.Text2, lines = 1)
                            else T("${ui.who ?: "The customer"} has ${Money.format(left.sumOf { it.balance })}" + (if (left.size > 1) " on ${left.size} notes" else ""), 14.sp, 800, V.GreenText, lines = 1)
                        }
                    }
                    // a shop's customer accounts (0114): this payment goes on the customer's account;
                    // loyalty points (0128) beside it: the customer's points off the bill. One row for
                    // both, so a low screen keeps its keypad.
                    val acct = ui.account?.takeIf { ui.exchangeOf == null && ui.check == null }
                    // points are used before any payment is taken (a collection's deposit is one): after, only what was used shows
                    val pts = ui.points?.takeIf { ui.pending == 0L || it.used > 0 }
                    if (acct != null || pts != null) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        acct?.let { a ->
                            Row(
                                Modifier.weight(1f).height(if (short) 50.dp else 56.dp).clip(RoundedCornerShape(12.dp)).background(V.BlueWash).clickable(enabled = !ui.busy) { vm.onAccount() }.padding(horizontal = 14.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                VIcon(VI.Receipt, 20.dp, V.BlueSoft)
                                T("On account", 16.sp, 800, V.BlueSoft)
                                T(
                                    when {
                                        a.typeId == null -> "Not on this till yet: let it sync"
                                        a.who == null -> "Pick the customer on the sale first"
                                        !a.allowed -> "Needs someone allowed to sell on account"
                                        else -> "${Money.format(ui.amount)} on ${a.who}'s account" + if (a.owes > 0) " · owes ${Money.format(a.owes)} now" else ""
                                    },
                                    13.sp, 600, V.Text2, lines = 1,
                                )
                            }
                        }
                        pts?.let { p ->
                            Row(
                                Modifier.weight(1f).height(if (short) 50.dp else 56.dp).clip(RoundedCornerShape(12.dp)).background(if (p.used > 0) V.GreenWash else V.BlueWash)
                                    .clickable(enabled = !ui.busy) { vm.askPoints(true) }.padding(horizontal = 14.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                VIcon(if (p.used > 0) VI.Check else VI.Receipt, 20.dp, if (p.used > 0) V.GreenText else V.BlueSoft)
                                T(if (p.used > 0) "Points used" else "Use points", 16.sp, 800, if (p.used > 0) V.GreenText else V.BlueSoft)
                                T(
                                    if (p.used > 0) "${Money.format(p.used)} off · ${Money.format(p.balance - p.used)} left"
                                    else "${p.who} has ${Money.format(p.balance)}",
                                    13.sp, 600, V.Text2, lines = 1,
                                )
                            }
                        }
                    }
                }
                // an exchange, or an edited order, with nothing for the customer to pay has nothing to count in
                val settled = (ui.exchangeOf != null && ui.amount == 0L) || (ui.net && ui.due == 0L)
                if (ui.cash && !settled) {
                    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                    val tight = PayFit.tight(maxHeight.value)
                    Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        Column(Modifier.weight(1.1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf("00", "0", "del")).forEach { row ->
                                Row(Modifier.weight(1f).heightIn(min = 44.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    row.forEach { k ->
                                        Box(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(12.dp)).background(V.Key2).clickable { vm.key(k) }, contentAlignment = Alignment.Center) {
                                            T(if (k == "del") "⌫" else k, 26.sp, 700)
                                        }
                                    }
                                }
                            }
                        }
                        // Tendered and Change are laid out first and are always whole:
                        // the change to give is the figure read out to the customer.
                        // The quick amounts between them take what room is left: both
                        // rows, one, or none, and never a squeezed one (PayFit).
                        Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(if (tight) 8.dp else 10.dp)) {
                            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Panel).border(1.dp, V.Stroke, RoundedCornerShape(12.dp)).padding(horizontal = 16.dp, vertical = if (tight) 8.dp else 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                T("Tendered", 13.sp, 700, V.Text2)
                                T(if (ui.tend.isEmpty()) Money.format(0) else Money.format(ui.tendered), if (tight) 24.sp else 30.sp, 800)
                            }
                            val a = ui.due
                            val quick = listOf(a, (a + 9_999) / 10_000 * 10_000, (a + 49_999) / 50_000 * 50_000, (a + 99_999) / 100_000 * 100_000, (a + 199_999) / 200_000 * 200_000)
                                .filter { it > 0 }.distinct().take(4)
                            // with room to spare they are as tall as they need to be, and Change sits under them as before
                            BoxWithConstraints(Modifier.weight(1f, fill = false).fillMaxWidth()) {
                                val rows = PayFit.quickRows(maxHeight.value)
                                val key = PayFit.quickKey(maxHeight.value, rows).dp
                                Column(verticalArrangement = Arrangement.spacedBy(PayFit.GAP.dp)) {
                                    quick.take(rows * 2).chunked(2).forEachIndexed { r, row ->
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            row.forEachIndexed { i, v ->
                                                VBtn(if (r == 0 && i == 0) "Exact" else Money.format(v), Modifier.weight(1f), V.BlueWash, V.BlueSoft, key, size = 16.sp, weight = 800) { vm.tender(v) }
                                            }
                                            if (row.size == 1) Spacer(Modifier.weight(1f))
                                        }
                                    }
                                }
                            }
                            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.GreenWash).padding(horizontal = 16.dp, vertical = if (tight) 10.dp else 14.dp), verticalAlignment = Alignment.Bottom) {
                                T("Change", 15.sp, 700, V.Dim)
                                Gap()
                                T(if (ui.short) "Short ${Money.format(ui.due - ui.tendered)}" else Money.format(ui.change), if (tight) 24.sp else 28.sp, 800, if (ui.short) V.RedText else V.GreenText)
                            }
                        }
                    }
                    }
                } else {
                    Column(
                        Modifier.weight(1f).fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(V.Panel)
                            .drawBehind {
                                drawRoundRect(V.Stroke2, cornerRadius = CornerRadius(16.dp.toPx(), 16.dp.toPx()), style = Stroke(1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(8.dp.toPx(), 6.dp.toPx()))))
                            }.verticalScroll(rememberScrollState()).padding(32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
                    ) {
                        VIcon(if (ui.method?.kind == "card" || ui.net && settled) VI.Cash else VI.Qr, 44.dp, V.Cyan, 1.6f)
                        val off = ui.edit?.takeIf { ui.net }?.let { "The ${Money.format(it.credit)} taken off ${it.order}" }
                        val say = when {
                            off != null && ui.giveBack > 0 -> "$off is more than what is added. Give ${Money.format(ui.giveBack)} back${ui.edit?.by?.let { " by $it" } ?: ""}, then press Give back to record it."
                            off != null && settled -> "$off pays for what is added exactly. Nothing changes hands: press Record."
                            settled && ui.shortBy > 0 -> "The goods that come back are worth ${Money.format(ui.shortBy)} and this shop does not refund. Go back and add to the sale until it comes to at least that."
                            settled && ui.noteOut > 0 -> "The goods that come back are worth ${Money.format(ui.noteOut)} more than this sale. That stays with the customer on a credit note, printed after the receipt: press Credit note to record the exchange." + if (ui.who == null) " Go back and add the customer first if they want it under their name." else ""
                            settled && ui.back > 0 -> "The goods that come back are worth ${Money.format(ui.back)} more than this sale. Give that back by ${ui.method?.name ?: "the payment type you pick"}, then press Give back to record the exchange."
                            settled -> "The goods that come back cover this sale exactly. Nothing changes hands: press Exchange to record it."
                            else -> ui.method?.let { how(it, ui.due) }
                        }
                        say?.let { T(it, 17.sp, 700, V.Soft, Modifier.width(440.dp), lines = 6, align = TextAlign.Center, height = 25.sp) }
                        if (!settled) Field(ui.reference, vm::reference, "Reference or last 4 digits (optional)", Modifier.width(360.dp))
                    }
                }
                val ok = !ui.busy && !ui.short && ui.shortBy == 0L && (ui.amount > 0 || (ui.split != "items" && ui.remaining == 0L && ui.lines.any { !it.info.line.paid }) || (settled && ui.remaining > 0))
                VBtn(
                    when {
                        ui.giveBack > 0 -> "Give back ${Money.format(ui.giveBack)}"
                        ui.net && settled -> "Record · nothing to pay"
                        settled && ui.shortBy > 0 -> "Pick something worth at least ${Money.format(ui.shortBy)}"
                        settled && ui.noteOut > 0 -> "Credit note for ${Money.format(ui.noteOut)}"
                        settled && ui.back > 0 -> "Give back ${Money.format(ui.back)}"
                        settled && ui.remaining > 0 -> "Exchange · nothing to pay"
                        ui.amount == 0L && ui.pending > 0 && ui.remaining == 0L -> "Record · paid by credit note"
                        ui.amount > 0 -> "${L.charge} ${Money.format(ui.due)}"
                        ui.lines.any { !it.info.line.paid } -> "Close · nothing to pay"
                        else -> "Nothing left to pay"
                    },
                    Modifier.fillMaxWidth(), if (ok) V.Green else V.GreenOff, if (ok) V.GreenInk else V.GreenOffText, if (short) 62.dp else 74.dp, 14.dp, 20.sp, 800,
                ) { vm.charge() }
            }
            }
        }
        }
        if (ui.asking == null) ui.done?.let { d -> Done(d, vm) { onFinish(d.kind) } }
        ui.asking?.let { AskReceipt(it, vm::answer) }
    }

    if (typing && ui.split == "amount") PieceSheet(ui.remaining, onDismiss = { typing = false }) { typing = false; vm.piece(it) }
    if (ui.noteAsk) NoteSheet(ui, onDismiss = { vm.askNote(false) }, onAll = { vm.useNotes() }) { vm.useNote(it) }
    if (ui.pointsAsk) ui.points?.let { p -> PointsSheet(p, onDismiss = { vm.askPoints(false) }) { vm.usePoints(it) } }

    if (leaving) {
        Sheet(onDismiss = { leaving = false }, width = 520.dp) {
            SheetHead("${Money.format(ui.pending)} is already taken", "Leaving now means giving it back: a bill paid in parts is only recorded once all of it is in.") { leaving = false }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Stay and finish", Modifier.weight(1f), V.Blue, Color.White, 60.dp, weight = 800) { leaving = false }
                VBtn("Give it back and leave", Modifier.weight(1f), V.RedWash, V.RedText, 60.dp) { leaving = false; vm.giveBack(); onBack() }
            }
        }
    }
}

// By amount: the part this payment is for, typed on a pad. As much as
// remains, or more, is all that remains: the last part needs no typing.
@Composable
private fun PieceSheet(remaining: Long, onDismiss: () -> Unit, onSet: (Long) -> Unit) {
    var typed by remember { mutableStateOf("") }
    val cents = PayParts.cents(typed)
    val part = PayParts.piece(cents, remaining)
    Sheet(onDismiss = onDismiss, width = 440.dp, gap = 14.dp) {
        SheetHead("How much now?", "Of the ${Money.format(remaining)} that remain. The rest is paid after it, another way.", onDismiss)
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Well).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.Bottom) {
            T("Rs", 15.sp, 700, V.Text2)
            Gap()
            T(typed.ifEmpty { "0" }, 30.sp, 800)
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf(".", "0", "del")).forEach { row ->
                Row(Modifier.height(54.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { k ->
                        Box(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(12.dp)).background(V.Key2).clickable { typed = PayParts.key(typed, k) }, contentAlignment = Alignment.Center) {
                            T(if (k == "del") "⌫" else k, 24.sp, 700)
                        }
                    }
                }
            }
        }
        VBtn(
            when {
                cents <= 0 -> "Type the amount"
                part == 0L -> "All ${Money.format(remaining)}"
                else -> "${Money.format(part)} now · ${Money.format(remaining - part)} after"
            },
            Modifier.fillMaxWidth(), if (cents > 0) V.Blue else V.Key, if (cents > 0) Color.White else V.Text2, 58.dp, weight = 800, enabled = cents > 0,
        ) { onSet(part) }
    }
}

// Loyalty points (0128): how much of the customer's points come off this
// bill, typed on a pad; nothing typed is the most they can. They come off
// as the Points discount, before VAT.
@Composable
private fun PointsSheet(p: PointsOffer, onDismiss: () -> Unit, onUse: (Long) -> Unit) {
    var typed by remember { mutableStateOf("") }
    val cents = PayParts.cents(typed)
    val use = if (typed.isEmpty()) p.most else minOf(cents, p.most)
    Sheet(onDismiss = onDismiss, width = 440.dp, gap = 14.dp) {
        SheetHead(
            "${p.who}'s points",
            "${p.who} has ${Money.format(p.balance)} in points. Up to ${Money.format(p.most)} can come off this bill, as a discount before VAT.",
            onDismiss,
        )
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Well).padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.Bottom) {
            T("Rs", 15.sp, 700, V.Text2)
            Gap()
            T(typed.ifEmpty { Money.plain(p.most) }, 30.sp, 800, if (typed.isEmpty()) V.Text2 else V.Text)
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(listOf("1", "2", "3"), listOf("4", "5", "6"), listOf("7", "8", "9"), listOf(".", "0", "del")).forEach { row ->
                Row(Modifier.height(54.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { k ->
                        Box(Modifier.weight(1f).fillMaxHeight().clip(RoundedCornerShape(12.dp)).background(V.Key2).clickable { typed = PayParts.key(typed, k) }, contentAlignment = Alignment.Center) {
                            T(if (k == "del") "⌫" else k, 24.sp, 700)
                        }
                    }
                }
            }
        }
        if (typed.isNotEmpty() && cents > p.most) T("At most ${Money.format(p.most)} on this bill", 13.sp, 600, V.Text2)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (p.used > 0) VBtn("Take them off", Modifier.weight(1f), V.RedWash, V.RedText, 58.dp) { onUse(0) }
            VBtn(
                if (use > 0) "Use ${Money.format(use)}" else "Type the amount",
                Modifier.weight(1f), if (use > 0) V.Blue else V.Key, if (use > 0) Color.White else V.Text2, 58.dp, weight = 800, enabled = use > 0,
            ) { onUse(use) }
        }
    }
}

// A credit note's number, scanned from its slip or typed (0109); or, with a
// customer on the sale, one of theirs, tapped.
@Composable
private fun NoteSheet(ui: PayUi, onDismiss: () -> Unit, onAll: () -> Unit, onUse: (String) -> Unit) {
    var typed by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { Scanner.codes.collect { onUse(it) } }
    Sheet(onDismiss = onDismiss, width = 480.dp, gap = 14.dp) {
        SheetHead("Credit note", "Scan the slip, or type the number on it. As much of the note as is due is used; the rest of the sale is paid any other way.", onDismiss)
        val mine = ui.notesLeft
        if (mine.isNotEmpty()) {
            T("${ui.who ?: "The customer"}'s notes", 14.sp, 700, V.Text2)
            Column(Modifier.fillMaxWidth().heightIn(max = 232.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                mine.forEach { n ->
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(V.Key).clickable { onUse(n.number) }.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            T(n.number, 15.sp, 700)
                            T(com.restopos.core.data.CreditBook.lastDay(n.valid_to), 12.5.sp, 600, if (com.restopos.core.data.CreditBook.endsSoon(n.valid_to)) V.AmberText else V.Text2)
                        }
                        T(Money.format(n.balance), 16.sp, 800, V.GreenText)
                    }
                }
            }
            // one is not enough for the bill: the lot, as far as it goes
            if (mine.size > 1 && mine.first().balance < ui.remaining) VBtn("Use them all · ${Money.format(minOf(mine.sumOf { it.balance }, ui.remaining))}", Modifier.fillMaxWidth(), V.Green, V.GreenInk, 54.dp, weight = 800) { onAll() }
        }
        Field(typed, { typed = it.uppercase().take(40) }, "CN number, as on the slip", Modifier.fillMaxWidth(), onDone = { if (typed.isNotBlank()) onUse(typed.trim()) })
        VBtn("Use it", Modifier.fillMaxWidth(), if (typed.isNotBlank()) V.Blue else V.Key, if (typed.isNotBlank()) Color.White else V.Text2, 58.dp, weight = 800, enabled = typed.isNotBlank()) { onUse(typed.trim()) }
    }
}

// Paid in full: the change to give, how the guest wants the receipt, and on
// to the next thing.
@Composable
private fun Done(d: PayDone, vm: PayViewModel, onFinish: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    BackHandler { onFinish() }
    Box(Modifier.fillMaxSize().background(V.Header.copy(alpha = 0.92f)).clickable(enabled = false) {}, contentAlignment = Alignment.Center) {
        Column(
            Modifier.width(520.dp).clip(RoundedCornerShape(22.dp)).background(V.Panel).border(1.dp, V.Stroke, RoundedCornerShape(22.dp))
                .padding(start = 32.dp, end = 32.dp, top = 36.dp, bottom = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(18.dp),
        ) {
            Box(Modifier.size(76.dp).clip(CircleShape).background(V.Green), contentAlignment = Alignment.Center) { VIcon(VI.Check, 40.dp, V.GreenInk, 2.8f) }
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
                T(if (d.exchange) "Exchange complete" else if (d.onAccount > 0 && d.onAccount == d.total) "Put on account" else "Payment complete", 26.sp, 800, spacing = (-0.5).sp)
                T("${Money.format(d.total)} · ${d.method}", 15.sp, 600, V.Text2)
            }
            if (d.onAccount > 0) {
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.BlueWash).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T("On account ${Money.format(d.onAccount)}", 16.sp, 800, V.BlueSoft)
                    T("They owe ${Money.format(d.owes)} on account now", 14.sp, 700, V.Dim)
                }
            }
            // loyalty points (0128): what the sale earned, and the balance now
            d.pointsBalance?.let { b ->
                T((if (d.earned > 0) "Points earned ${Money.format(d.earned)} · " else "") + "balance ${Money.format(b)}", 15.sp, 700, V.GreenText)
            }
            // change, and what an edited order still owes back another way, can both be due
            listOfNotNull(
                ("Give change" to d.change).takeIf { d.change > 0 && d.note == 0L },
                ("Give back" + (d.backBy?.let { " by $it" } ?: "") to d.back).takeIf { d.back > 0 && d.note == 0L },
                ("On a credit note, printed with the receipt" to d.note).takeIf { d.note > 0 },
            ).forEach { (what, sum) ->
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.GreenWash).padding(16.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    T(what, 14.sp, 700, V.Dim)
                    T(Money.format(sum), 44.sp, 800, V.GreenText, spacing = (-1.5).sp)
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                VBtn("Print", Modifier.weight(1f)) { vm.printCopy(d) }
                VBtn("Email", Modifier.weight(1f)) {
                    scope.launch { vm.receiptText(d)?.let { text -> share(context, text, "Your receipt", d.email, whatsapp = false)?.let { Toaster.say(it) } } }
                }
                VBtn("WhatsApp", Modifier.weight(if (d.giftUntil != null) 1.25f else 1f), pad = 6.dp) {
                    scope.launch { vm.receiptText(d)?.let { text -> share(context, text, "Your receipt", d.phone, whatsapp = true)?.let { Toaster.say(it) } } }
                }
                if (d.giftUntil != null) {
                    var goods by remember { mutableStateOf<com.restopos.core.data.OrderOps.Giftable?>(null) }
                    VBtn("Gift receipt", Modifier.weight(1.25f), pad = 6.dp) { scope.launch { goods = vm.giftable(d) } }
                    goods?.let { g -> com.restopos.feature.receipts.GiftPrintDialog(g, onPrint = { goods = null; vm.printGift(d, it) }) { goods = null } }
                }
            }
            VBtn(
                when { d.kind == "counter" || d.kind == "tab" -> "Next sale"; d.table != null -> "Done · free ${d.table}"; else -> "Done" },
                Modifier.fillMaxWidth(), V.Blue, Color.White, 64.dp, 14.dp, 17.sp, 800, onClick = onFinish,
            )
        }
    }
}
