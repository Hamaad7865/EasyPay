package com.restopos.feature.stock

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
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
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.Scanner
import com.restopos.core.common.Uuid7
import com.restopos.core.data.Approvals
import com.restopos.core.data.DocLines
import com.restopos.core.data.RetailSales
import com.restopos.core.data.StaffMember
import com.restopos.core.data.StaffSession
import com.restopos.core.data.TransferForm
import com.restopos.core.data.Transfers
import com.restopos.core.database.ItemEntity
import com.restopos.core.database.ItemVariantEntity
import com.restopos.core.database.StockLevelEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.network.dto.BranchRow
import com.restopos.core.network.dto.StockRequestRow
import com.restopos.core.network.dto.TransferBoard
import com.restopos.core.network.dto.TransferLineRow
import com.restopos.core.network.dto.TransferRow
import com.restopos.core.sync.SessionStore
import com.restopos.core.ui.Caps
import com.restopos.core.ui.Field
import com.restopos.core.ui.Gap
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.Sheet
import com.restopos.core.ui.SheetHead
import com.restopos.core.ui.T
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.core.ui.panel
import com.restopos.core.ui.press
import com.restopos.feature.retail.NumAsk
import com.restopos.feature.retail.NumSheet
import com.restopos.feature.retail.ProductPane
import com.restopos.feature.retail.ProductPick
import com.restopos.feature.retail.WhichSheet
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import javax.inject.Inject

// Behind the Transfers tab: what is on its way to this shop and is received
// here, what the other branches ask of it, what it asks of them, and the
// paper being written. Everything is the server's: the list is asked for when
// the tab opens and after every change, and a tablet that is offline says so.
@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class TransfersViewModel @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val sales: RetailSales,
    private val transfers: Transfers,
    private val staff: StaffSession,
    private val approvals: Approvals,
) : ViewModel() {
    private val store = flow { emit(session.storeId()) }
    val here: StateFlow<String?> = store.stateIn(viewModelScope, SharingStarted.Eagerly, null)
    val board: StateFlow<TransferBoard?> = transfers.board
    val items: StateFlow<Map<String, ItemEntity>> = db.stock().everyItem().map { rows -> rows.associateBy { it.id } }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())
    private val variants: StateFlow<Map<String, ItemVariantEntity>> = db.stock().everyVariant().map { rows -> rows.associateBy { it.id } }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())
    // what this shop holds, as the tablet knows it
    val levels: StateFlow<Map<Pair<String, String>, Int>> = store.flatMapLatest { s -> if (s == null) emptyFlow<List<StockLevelEntity>>() else db.retail().levels(s) }
        .map { rows -> rows.associate { (it.item_id to it.variant_id) to it.qty } }.stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())

    val loading = MutableStateFlow(false)
    // why the list could not be read; what was read before stays under it
    val offline = MutableStateFlow<String?>(null)
    // the paper being written, or none
    private val _draft = MutableStateFlow<TransferForm.Paper?>(null)
    val draft: StateFlow<TransferForm.Paper?> = _draft
    // one opened from the list: a transfer or a request, by its id
    val open = MutableStateFlow<String?>(null)
    // what was typed as arrived, by line, for the transfer that is open
    val got = MutableStateFlow<Map<String, Int>>(emptyMap())
    val asking = MutableStateFlow<NumAsk?>(null)
    val busy = MutableStateFlow(false)
    val problem = MutableStateFlow<String?>(null)

    val pane = ProductPick(viewModelScope, db, session, sales, said = { i, v -> "On the list · ${sales.nameOf(i, v)}" }, onAdd = { i, v -> add(i, v) })

    fun load() = viewModelScope.launch {
        if (loading.value) return@launch
        loading.value = true
        transfers.load().fold({ offline.value = null }, { offline.value = it.message })
        loading.value = false
    }

    // Stock check's "Ask for it": a request to that branch, begun with one of it.
    fun takeWanted() {
        val w = transfers.wanted.value ?: return
        transfers.wanted.value = null
        // a request to that branch is being written already: this goes on it
        val p = _draft.value?.takeIf { it.kind == TransferForm.Kind.Ask && it.other == w.branch } ?: TransferForm.Paper(Uuid7.next(), TransferForm.Kind.Ask, w.branch)
        begin(p.copy(lines = DocLines.add(p.lines, w.item, w.variant, 1000, 0)))
    }

    fun held(item: String, variant: String): Int = levels.value[item to variant] ?: 0
    private fun counted(item: ItemEntity): Boolean = item.track_stock || pane.cats.value.firstOrNull { it.id == item.category_id }?.is_stock == true
    fun name(item: String, variant: String): String = items.value[item]?.let { sales.nameOf(it, variants.value[variant]) } ?: "A product that is no longer there"
    fun weighed(item: String): Boolean = items.value[item]?.sold_by == "weight"
    fun others(b: TransferBoard?): List<BranchRow> = b?.branches.orEmpty().filter { it.id != here.value }
    fun branch(b: TransferBoard?, id: String?): String? = b?.branches?.firstOrNull { it.id == id }?.name

    // ---- writing one ----
    private fun begin(p: TransferForm.Paper) { open.value = null; problem.value = null; _draft.value = p }
    fun askFor() = begin(TransferForm.Paper(Uuid7.next(), TransferForm.Kind.Ask, others(board.value).singleOrNull()?.id))
    fun sendSome() = begin(TransferForm.Paper(Uuid7.next(), TransferForm.Kind.Send, others(board.value).singleOrNull()?.id))
    // The answer to a request: what was asked for, as far as this shop has it.
    fun answer(r: StockRequestRow) = begin(TransferForm.answer(Uuid7.next(), r, ::held))
    fun leave() { if (!busy.value) { _draft.value = null; problem.value = null } }

    private fun keep(p: TransferForm.Paper) { _draft.value = p; problem.value = null }
    fun other(id: String) { _draft.value?.takeIf { it.request == null }?.let { keep(it.copy(other = id)) } }
    fun note(text: String) { _draft.value?.let { keep(it.copy(note = text.take(200))) } }
    private fun add(item: ItemEntity, variant: ItemVariantEntity?): Boolean {
        val p = _draft.value ?: return false
        if (!counted(item)) {
            Toaster.say("${item.name}: its stock is not counted, so it is not moved between branches here. Switch on \"Count its stock\" for it on Products & stock.")
            return false
        }
        keep(p.copy(lines = DocLines.add(p.lines, item.id, variant?.id ?: "", 1000, 0)))
        return true
    }
    fun scanned(code: String) { if (_draft.value != null) pane.scanned(code) }
    fun askQty(l: DocLines.Line) {
        val w = weighed(l.item)
        val kind = _draft.value?.kind ?: return
        asking.value = NumAsk(name(l.item, l.variant), if (kind == TransferForm.Kind.Ask) "How much to ask for" else "How much to send", if (w) "kg" else "", if (w) 3 else 0, "") { typed ->
            val qty = DocLines.typed(typed)
            if (qty == null) Toaster.say("That is not a quantity.")
            else _draft.value?.let { keep(it.copy(lines = DocLines.setQty(it.lines, l.item, l.variant, qty))) }
        }
    }
    fun remove(l: DocLines.Line) { _draft.value?.let { keep(it.copy(lines = DocLines.setQty(it.lines, l.item, l.variant, 0))) } }
    fun closeAsk() { asking.value = null }

    // ---- one that is open ----
    fun look(id: String) { got.value = emptyMap(); problem.value = null; open.value = id }
    fun shut() { if (!busy.value) { open.value = null; problem.value = null } }
    fun askArrived(l: TransferLineRow) {
        val w = weighed(l.itemId)
        asking.value = NumAsk(TransferForm.name(l), "How much of ${DocLines.shown(l.qty, w)} arrived", if (w) "kg" else "", if (w) 3 else 0, "") { typed ->
            val qty = DocLines.typed(typed)
            when {
                qty == null -> Toaster.say("That is not a quantity.")
                qty > l.qty -> Toaster.say("Only ${DocLines.shown(l.qty, w)} was sent. If more came, ask the branch that sent it to send the rest on another transfer.")
                else -> got.value = got.value + (l.id to qty)
            }
        }
    }

    // ---- doing it ----
    // Someone who may not is asked for the PIN of someone who may; `word`: who already gave theirs for this tab.
    private fun doing(permission: String, what: String, word: StaffMember?, run: suspend (StaffMember?) -> Result<Unit>, said: String, after: () -> Unit) {
        val by = word?.takeIf { it.can(permission) }
        if (!staff.can(permission) && by == null) { approvals.ask(permission, what) { who -> go(who, run, said, after) }; return }
        go(by, run, said, after)
    }
    private fun go(by: StaffMember?, run: suspend (StaffMember?) -> Result<Unit>, said: String, after: () -> Unit) = viewModelScope.launch {
        if (busy.value) return@launch
        busy.value = true
        problem.value = null
        val out = run(by)
        busy.value = false
        // refused, it may be because someone else was quicker: the list is asked for again
        out.fold({ after(); offline.value = null; Toaster.say(said) }, { problem.value = it.message ?: "That did not work. Try again."; load() })
    }

    fun finish(word: StaffMember?) {
        val p = _draft.value ?: return
        TransferForm.problem(p)?.let { problem.value = it; return }
        val to = branch(board.value, p.other) ?: "the other branch"
        if (p.kind == TransferForm.Kind.Ask) doing(
            transfers.inPermission(), "ask another branch for stock", word, { transfers.ask(p, it) },
            "$to has been asked. They send it, or say why not.", { _draft.value = null },
        )
        else {
            if (TransferForm.short(p.lines, ::held).isNotEmpty()) { problem.value = "There is less here than that of the lines in red. Lower them first."; return }
            doing(Transfers.ADJUST, "send stock to another branch", word, { transfers.send(p, it) }, "It is on its way to $to, and has left this shop's stock.", { _draft.value = null })
        }
    }
    fun receive(t: TransferRow, word: StaffMember?) {
        val short = TransferForm.missing(t, got.value).size
        doing(
            transfers.inPermission(), "receive stock from another branch", word, { transfers.receive(t.id, TransferForm.got(t, got.value), it) },
            if (short == 0) "${t.number} is received: it is in this shop's stock." else "${t.number} is received. What did not arrive is written off as lost.", { open.value = null },
        )
    }
    fun callBack(t: TransferRow, word: StaffMember?) =
        doing(Transfers.ADJUST, "call a transfer back", word, { transfers.callBack(t.id, it) }, "${t.number} is called back: it is in this shop's stock again.", { open.value = null })
    fun decline(r: StockRequestRow, why: String, word: StaffMember?) =
        doing(Transfers.ADJUST, "answer another branch", word, { transfers.decline(r.id, why, it) }, "${r.forName} is told it cannot be sent.", { open.value = null })
    fun takeBack(r: StockRequestRow, word: StaffMember?) =
        doing(transfers.inPermission(), "take a request back", word, { transfers.takeBack(r.id, it) }, "The request is taken back.", { open.value = null })
}

private fun products(n: Int) = if (n == 1) "1 product" else "$n products"
// "2026-12-24T08:05:00+00:00" on this tablet's own clock: "24 Dec, 12:05"
private fun day(at: String?): String? = at?.let {
    runCatching {
        java.time.OffsetDateTime.parse(it).atZoneSameInstant(java.time.ZoneId.systemDefault()).format(java.time.format.DateTimeFormatter.ofPattern("d MMM, HH:mm", java.util.Locale.ENGLISH))
    }.getOrNull()
}

// Transfers: the list, or the paper being written.
// approver: who gave their word for this tab, when the person at the till may not receive.
@Composable
fun TransfersTab(vm: TransfersViewModel, approver: StaffMember?) {
    val draft by vm.draft.collectAsState()
    val board by vm.board.collectAsState()
    val here by vm.here.collectAsState()
    val open by vm.open.collectAsState()
    val asking by vm.asking.collectAsState()
    val picking by vm.pane.picking.collectAsState()
    LaunchedEffect(Unit) { vm.takeWanted(); vm.load() }
    // while a paper is being written, a scanned barcode is one more of its product
    LaunchedEffect(Unit) { Scanner.codes.collect { vm.scanned(it) } }

    val p = draft
    if (p == null) TransferList(vm, board, here) else TransferEdit(vm, p, board, approver)

    val b = board
    val at = here
    if (p == null && open != null && b != null && at != null) {
        b.transfers.firstOrNull { it.id == open }?.let { TransferRecord(vm, it, at, approver) }
        b.requests.firstOrNull { it.id == open }?.let { RequestRecord(vm, it, at, approver) }
    }
    picking?.let {
        val send = p?.kind == TransferForm.Kind.Send
        WhichSheet(vm.pane, it, "Which ones ${if (send) "are sent" else "do you need"}? One of each is added: change how many on the list.", none = "Tap the ones you mean") { n -> "Add $n" }
    }
    asking?.let { NumSheet(it) { vm.closeAsk() } }
}

@Composable
private fun TransferList(vm: TransfersViewModel, board: TransferBoard?, here: String?) {
    val loading by vm.loading.collectAsState()
    val offline by vm.offline.collectAsState()

    Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            T(if (loading) "Asking the server…" else "Stock between this shop and the other branches", 15.sp, 600, V.Text2, Modifier.weight(1f))
            VBtn("Look again", height = 48.dp, pad = 18.dp, enabled = !loading) { vm.load() }
            VBtn("Send stock", height = 48.dp, pad = 18.dp, enabled = board != null) { vm.sendSome() }
            VBtn("Ask a branch for stock", bg = V.Blue, fg = Color.White, height = 48.dp, pad = 20.dp, enabled = board != null) { vm.askFor() }
        }
        offline?.let {
            T(if (board == null) it else "$it This is the list as it was before.", 14.sp, 600, V.AmberText, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(V.AmberWash).padding(horizontal = 14.dp, vertical = 10.dp), lines = 3)
        }
        if (board == null || here == null) return@Column
        val coming = TransferForm.coming(board, here)
        val asked = TransferForm.askedOfUs(board, here)
        val wanted = TransferForm.askedByUs(board, here)
        val going = TransferForm.going(board, here)
        val shut = board.transfers.filter { it.status != "sent" }
        val answered = board.requests.filter { it.status == "declined" || it.status == "cancelled" }
        if (coming.isEmpty() && asked.isEmpty() && wanted.isEmpty() && going.isEmpty() && shut.isEmpty() && answered.isEmpty()) {
            T("Nothing is moving between this shop and the others. Ask a branch for what you need, or send one what you have too many of.", 15.sp, 500, V.Text2, Modifier.padding(40.dp), lines = 3)
            return@Column
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f).panel(), contentPadding = PaddingValues(vertical = 8.dp)) {
            section("To receive", coming, { it.id }) { t -> PaperRow("${t.number} · from ${t.fromName}", listOfNotNull(products(t.lines.size), day(t.at)?.let { "sent $it" }, t.note), "Receive", V.GreenText) { vm.look(t.id) } }
            section("Asked of this shop", asked, { it.id }) { r -> PaperRow("${r.number} · ${r.forName} needs", listOfNotNull(products(r.lines.size), day(r.at), r.note), "Answer", V.AmberText) { vm.look(r.id) } }
            section("Asked by this shop", wanted, { it.id }) { r -> PaperRow("${r.number} · asked of ${r.fromName}", listOfNotNull(products(r.lines.size), day(r.at), r.note), "Waiting", V.Text2) { vm.look(r.id) } }
            section("Sent from here, not received yet", going, { it.id }) { t -> PaperRow("${t.number} · to ${t.toName}", listOfNotNull(products(t.lines.size), day(t.at)?.let { "sent $it" }, t.note), "On its way", V.Text2) { vm.look(t.id) } }
            section("Done in the last two weeks", shut, { it.id }) { t ->
                val short = t.lines.count { l -> l.received != null && l.received < l.qty }
                PaperRow(
                    "${t.number} · ${if (t.toStore == here) "from ${t.fromName}" else "to ${t.toName}"}", listOfNotNull(products(t.lines.size), day(t.at)?.let { "sent $it" }, if (short > 0) "$short came short" else null),
                    if (t.status == "cancelled") "Called back" else "Received", if (short > 0) V.AmberText else V.Text3,
                ) { vm.look(t.id) }
            }
            section("Not sent", answered, { it.id }) { r ->
                PaperRow(
                    "${r.number} · ${if (r.forStore == here) "asked of ${r.fromName}" else "asked by ${r.forName}"}", listOfNotNull(products(r.lines.size), r.answer),
                    if (r.status == "declined") "Declined" else "Taken back", V.Text3,
                ) { vm.look(r.id) }
            }
        }
    }
}

private fun <A : Any> LazyListScope.section(title: String, rows: List<A>, id: (A) -> String, row: @Composable (A) -> Unit) {
    if (rows.isEmpty()) return
    item(key = title) { Caps(title, modifier = Modifier.padding(start = 18.dp, top = 12.dp, bottom = 4.dp)) }
    items(rows, key = { id(it) }) { row(it) }
}

@Composable
private fun PaperRow(title: String, under: List<String>, state: String, tone: Color, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().press(0.99f, onClick).padding(horizontal = 18.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            T(title, 16.sp, 700)
            T(under.joinToString(" · "), 13.sp, 500, V.Text2)
        }
        T(state, 14.sp, 700, tone)
    }
}

// A paper being written: on the left the other branch and the lines, on the right the products to tap or scan onto it.
@Composable
private fun TransferEdit(vm: TransfersViewModel, p: TransferForm.Paper, board: TransferBoard?, approver: StaffMember?) {
    val busy by vm.busy.collectAsState()
    val problem by vm.problem.collectAsState()
    val items by vm.items.collectAsState()
    val levels by vm.levels.collectAsState()
    var picking by remember { mutableStateOf(false) }
    val send = p.kind == TransferForm.Kind.Send
    val other = vm.branch(board, p.other)

    Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(Modifier.width(460.dp).fillMaxHeight().panel().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                T(if (p.requestNumber != null) "Answering ${p.requestNumber}" else if (send) "Send stock" else "Ask for stock", 19.sp, 800, spacing = (-0.4).sp)
                Gap()
                VBtn("Back to the list", height = 40.dp, pad = 14.dp, size = 14.sp, enabled = !busy) { vm.leave() }
            }
            // the answer to a request goes to the branch that asked
            if (p.request != null) T("To ${other ?: "the branch that asked"}", 15.sp, 600, V.Text2)
            else VBtn(if (other == null) (if (send) "To: pick a branch" else "Ask: pick a branch") else if (send) "To $other" else "Ask $other", Modifier.fillMaxWidth(), height = 44.dp, size = 14.sp) { picking = true }
            Field(p.note, { vm.note(it) }, if (send) "A note, such as who takes it" else "A note, such as when you need it", Modifier.fillMaxWidth(), height = 44.dp)
            if (p.lines.isEmpty()) {
                T(
                    if (p.request != null) "This shop has none of what was asked for. Add something else, or go back and say it cannot be sent."
                    else "Nothing on it yet. Tap a product on the right, search for it, or scan it.",
                    14.sp, 500, V.Text2, Modifier.weight(1f).padding(vertical = 12.dp), lines = 4,
                )
            } else LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                items(p.lines, key = { it.item + "/" + it.variant }) { l ->
                    val w = vm.weighed(l.item)
                    val here = levels[l.item to l.variant] ?: 0
                    val bad = send && l.qty > here
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(if (bad) V.Red.copy(alpha = 0.12f) else V.Well).padding(start = 12.dp, end = 6.dp, top = 6.dp, bottom = 6.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            T(if (items.isEmpty()) "" else vm.name(l.item, l.variant), 14.sp, 700, if (bad) V.RedText else V.Text, lines = 2, height = 17.sp)
                            T(if (here <= 0) "None in this shop" else "${DocLines.shown(here, w)} in this shop", 12.sp, 500, if (bad) V.RedText else V.Text3)
                        }
                        VBtn(DocLines.shown(l.qty, w), height = 44.dp, pad = 14.dp, size = 15.sp, weight = 800) { vm.askQty(l) }
                        IconKey(VI.Close, size = 44.dp, onClick = { vm.remove(l) })
                    }
                }
            }
            problem?.let {
                T(it, 14.sp, 600, V.RedText, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(V.Red.copy(alpha = 0.12f)).padding(horizontal = 12.dp, vertical = 8.dp), lines = 4)
            }
            T(if (send) "It leaves this shop's stock now, and is theirs once they receive it." else "Nothing moves by asking: they send it, or say why not.", 13.sp, 500, V.Text3, lines = 2)
            VBtn(
                if (busy) "One moment…" else if (send) "Send it" else "Ask for it", Modifier.fillMaxWidth(), if (send) V.Green else V.Blue, if (send) V.GreenInk else Color.White, 48.dp,
                weight = 800, enabled = !busy,
            ) { vm.finish(approver) }
        }
        ProductPane(vm.pane, Modifier.weight(1f))
    }

    if (picking) Sheet(onDismiss = { picking = false }, width = 520.dp, gap = 10.dp) {
        SheetHead(if (send) "Which branch does it go to?" else "Which branch do you ask?") { picking = false }
        LazyColumn(Modifier.heightIn(max = 420.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(vm.others(board), key = { it.id }) { s ->
                VBtn(s.name, Modifier.fillMaxWidth(), bg = if (s.id == p.other) V.On else V.Key, fg = if (s.id == p.other) V.OnText else V.Text, height = 52.dp) { vm.other(s.id); picking = false }
            }
        }
    }
}

@Composable
private fun Refusal(vm: TransfersViewModel) {
    val problem by vm.problem.collectAsState()
    problem?.let {
        T(it, 14.sp, 600, V.RedText, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(V.Red.copy(alpha = 0.12f)).padding(horizontal = 12.dp, vertical = 8.dp), lines = 4)
    }
}

// A transfer that was tapped: received here, called back from here, or only looked at.
@Composable
private fun TransferRecord(vm: TransfersViewModel, t: TransferRow, here: String, approver: StaffMember?) {
    val busy by vm.busy.collectAsState()
    val typed by vm.got.collectAsState()
    val receiving = t.status == "sent" && t.toStore == here
    val missing = if (receiving) TransferForm.missing(t, typed) else emptyList()

    Sheet(onDismiss = { vm.shut() }, width = 640.dp, gap = 12.dp) {
        SheetHead(
            if (receiving) "Receive ${t.number}" else "${t.number} · ${if (t.toStore == here) "from ${t.fromName}" else "to ${t.toName}"}",
            listOfNotNull(if (receiving) "from ${t.fromName}" else null, day(t.at)?.let { "sent $it" }, t.by?.let { "by $it" }).joinToString(" · "),
        ) { vm.shut() }
        t.note?.let { T(it, 14.sp, 500, V.Text2, lines = 3) }
        if (receiving) T("Count what is in the box. Tap a figure to change it when less arrived than was sent.", 14.sp, 500, V.Text2, lines = 2)
        LazyColumn(Modifier.heightIn(max = 340.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            items(t.lines, key = { it.id }) { l ->
                val w = vm.weighed(l.itemId)
                val n = if (receiving) typed[l.id] ?: l.qty else l.received ?: l.qty
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(V.Well).padding(start = 12.dp, end = 8.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        T(TransferForm.name(l), 15.sp, 700, lines = 2)
                        T(if (n < l.qty) "${DocLines.shown(l.qty, w)} sent, ${DocLines.shown(l.qty - n, w)} did not arrive" else "${DocLines.shown(l.qty, w)} sent", 12.sp, 500, if (n < l.qty) V.AmberText else V.Text3)
                    }
                    if (receiving) VBtn(DocLines.shown(n, w), height = 44.dp, pad = 16.dp, weight = 800, enabled = !busy) { vm.askArrived(l) }
                    else T(DocLines.shown(n, w), 15.sp, 700, modifier = Modifier.width(80.dp), align = TextAlign.End)
                }
            }
        }
        if (missing.isNotEmpty()) T(
            "What did not arrive (${products(missing.size)}) is written off as lost in this shop's books, under ${t.number}. This cannot be changed afterwards.",
            14.sp, 600, V.AmberText, lines = 3,
        )
        Refusal(vm)
        when {
            receiving -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Not yet", Modifier.weight(1f), enabled = !busy) { vm.shut() }
                VBtn(if (busy) "Receiving…" else if (missing.isEmpty()) "All of it arrived" else "Receive what arrived", Modifier.weight(2f), V.Green, V.GreenInk, weight = 800, enabled = !busy) { vm.receive(t, approver) }
            }
            t.status == "sent" -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Call it back", Modifier.weight(1f), fg = V.RedText, enabled = !busy) { vm.callBack(t, approver) }
                VBtn("Done", Modifier.weight(1f), enabled = !busy) { vm.shut() }
            }
            else -> VBtn("Done", Modifier.fillMaxWidth()) { vm.shut() }
        }
    }
}

// A request that was tapped: answered here, taken back from here, or only looked at.
@Composable
private fun RequestRecord(vm: TransfersViewModel, r: StockRequestRow, here: String, approver: StaffMember?) {
    val busy by vm.busy.collectAsState()
    val levels by vm.levels.collectAsState()
    var declining by remember(r.id) { mutableStateOf(false) }
    var why by remember(r.id) { mutableStateOf("") }
    val toAnswer = r.status == "open" && r.fromStore == here

    Sheet(onDismiss = { vm.shut() }, width = 640.dp, gap = 12.dp, top = declining) {
        SheetHead(
            if (r.fromStore == here) "${r.forName} asks for this" else "Asked of ${r.fromName}",
            listOfNotNull(r.number, day(r.at), r.by?.let { "by $it" }).joinToString(" · "),
        ) { vm.shut() }
        r.note?.let { T(it, 14.sp, 500, V.Text2, lines = 3) }
        r.answer?.let { T("Answer: $it", 14.sp, 600, V.AmberText, lines = 3) }
        LazyColumn(Modifier.heightIn(max = if (declining) 180.dp else 340.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            items(r.lines, key = { it.id }) { l ->
                val w = vm.weighed(l.itemId)
                val held = levels[l.itemId to l.variantId.orEmpty()] ?: 0
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(V.Well).padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        T(TransferForm.name(l), 15.sp, 700, lines = 2)
                        if (toAnswer) T(if (held <= 0) "None in this shop" else "${DocLines.shown(held, w)} in this shop", 12.sp, 500, if (held < l.qty) V.AmberText else V.Text3)
                    }
                    T(DocLines.shown(l.qty, w), 15.sp, 800, modifier = Modifier.width(80.dp), align = TextAlign.End)
                }
            }
        }
        if (declining) Field(why, { why = it.take(200) }, "Why not? ${r.forName} reads this", Modifier.fillMaxWidth(), height = 48.dp)
        Refusal(vm)
        when {
            toAnswer && declining -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Back", Modifier.weight(1f), enabled = !busy) { declining = false }
                VBtn(if (busy) "One moment…" else "Tell them no", Modifier.weight(1f), V.Red, Color.White, weight = 800, enabled = !busy) { vm.decline(r, why, approver) }
            }
            toAnswer -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("It cannot be sent", Modifier.weight(1f), enabled = !busy) { declining = true }
                VBtn("Send it", Modifier.weight(1f), V.Green, V.GreenInk, weight = 800, enabled = !busy) { vm.answer(r) }
            }
            r.status == "open" -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                VBtn("Take it back", Modifier.weight(1f), fg = V.RedText, enabled = !busy) { vm.takeBack(r, approver) }
                VBtn("Done", Modifier.weight(1f), enabled = !busy) { vm.shut() }
            }
            else -> VBtn("Done", Modifier.fillMaxWidth()) { vm.shut() }
        }
    }
}
