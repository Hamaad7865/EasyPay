package com.restopos.feature.retail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.restopos.core.common.Money
import com.restopos.core.common.Scanner
import com.restopos.core.data.CreditBook
import com.restopos.core.data.CreditHolder
import com.restopos.core.data.CreditNotes
import com.restopos.core.database.CreditNoteEntity
import com.restopos.core.database.CustomerEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.ui.Caps
import com.restopos.core.ui.Field
import com.restopos.core.ui.IconKey
import com.restopos.core.ui.ScreenHead
import com.restopos.core.ui.T
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import com.restopos.core.ui.VI
import com.restopos.feature.customers.CustomerPicker
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import javax.inject.Inject

// What is open on the right: a customer with all their notes, or the one note
// that names nobody, found by its number.
sealed interface CreditOpen {
    data class Of(val customerId: String, val customer: CustomerEntity?, val notes: List<CreditNoteEntity>) : CreditOpen
    data class Nameless(val note: CreditNoteEntity) : CreditOpen
}

// Behind the Credit notes screen (server 0109): which customers have credit to
// spend, their notes, and the slips again. A note is money to whoever holds its
// slip, so one that names nobody is not in the list: it opens by its number.
@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class CreditNotesViewModel @Inject constructor(
    private val db: TillDatabase,
    private val notes: CreditNotes,
) : ViewModel() {
    val query = MutableStateFlow("")
    val soonOnly = MutableStateFlow(false)
    // a customer's id, or a nameless note's
    private sealed interface Pick { data class Customer(val id: String) : Pick; data class Note(val id: String) : Pick }
    private val picked = MutableStateFlow<Pick?>(null)
    // what can be spent goes by the day; read again each time the screen opens
    private val today = MutableStateFlow(CreditNotes.today())

    private val holders: Flow<List<CreditHolder>> = today.flatMapLatest { db.notes().held(it) }.map { CreditBook.holders(it) }
    val rows: StateFlow<List<CreditHolder>> = combine(holders, query, soonOnly) { all, q, soon ->
        CreditBook.find(all, q).filter { h -> !soon || h.notes.any { CreditBook.endsSoon(it.valid_to) } }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val open: StateFlow<CreditOpen?> = picked.flatMapLatest { p ->
        when (p) {
            null -> flowOf(null)
            is Pick.Customer -> db.notes().of(p.id).map { CreditOpen.Of(p.id, db.customers().customer(p.id), it) }
            is Pick.Note -> db.notes().watch(p.id).map { n -> n?.let { CreditOpen.Nameless(it) } }
        }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)

    fun start() { today.value = CreditNotes.today(); query.value = ""; soonOnly.value = false; picked.value = null }
    fun pick(customerId: String) { picked.value = Pick.Customer(customerId) }

    // A slip scanned, or a whole number typed and entered.
    fun number(code: String) = viewModelScope.launch {
        if (code.isBlank()) return@launch
        val n = notes.find(code)
        if (n == null) {
            // a name or a phone that fits one customer opens them
            rows.value.singleOrNull()?.takeIf { code.trim() == query.value.trim() }?.let { pick(it.customerId); return@launch }
            Toaster.say("This till does not know credit note ${code.trim()}. Let it sync and try again.")
            return@launch
        }
        query.value = ""
        soonOnly.value = false
        picked.value = n.customer_id?.let { Pick.Customer(it) } ?: Pick.Note(n.id)
        notes.refusal(n)?.let { Toaster.say(it) }
    }

    fun name(n: CreditNoteEntity, customerId: String) = viewModelScope.launch {
        notes.name(n.id, customerId).fold({ pick(customerId); Toaster.say("Credit note ${n.number} is in ${db.customers().customer(customerId)?.name ?: "the customer"}'s name") }, { Toaster.say(it.message) })
    }

    fun printNote(n: CreditNoteEntity) = viewModelScope.launch {
        notes.printAgain(n.id).fold({ Toaster.say("Credit note ${n.number} sent to the printer") }, { Toaster.say(it.message) })
    }
    fun printCredit(customerId: String) = viewModelScope.launch {
        notes.printCredit(customerId).fold({ Toaster.say("Sent to the printer") }, { Toaster.say(it.message) })
    }
    fun refusal(n: CreditNoteEntity): String? = notes.refusal(n)
}

// ---------------------------------------------------------------- the screen

// onCustomer: the customer goes on the sale on the register. onUse: one note pays for it.
@Composable
fun CreditNotesScreen(vm: CreditNotesViewModel, onBack: () -> Unit, onCustomer: (String) -> Unit, onUse: (CreditNoteEntity) -> Unit) {
    val rows by vm.rows.collectAsState()
    val open by vm.open.collectAsState()
    val q by vm.query.collectAsState()
    val soon by vm.soonOnly.collectAsState()
    LaunchedEffect(Unit) { vm.start(); Scanner.codes.collect { vm.number(it) } }

    Row(Modifier.fillMaxSize().padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                IconKey(VI.Back, tint = V.Text, onClick = onBack)
                ScreenHead("What each customer has to spend here.", "Credit notes", Modifier.weight(1f))
            }
            Field(q, { vm.query.value = it.take(40) }, "Name, phone or note number, or scan the slip", Modifier.fillMaxWidth(), height = 50.dp, bg = V.Panel, onDone = { vm.number(q) })
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                T(if (rows.isEmpty()) "" else "${rows.size} ${if (rows.size == 1) "customer has" else "customers have"} ${Money.format(rows.sumOf { it.credit })}", 13.sp, 700, V.Text2, Modifier.weight(1f))
                VBtn("Ending within ${CreditBook.SOON} days", bg = if (soon) V.On else V.Key, fg = if (soon) V.OnText else V.Text, height = 40.dp) { vm.soonOnly.value = !soon }
            }
            LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (rows.isEmpty()) item {
                    T(
                        when {
                            q.isNotBlank() -> "No customer with credit matches “${q.trim()}”. For a note with no name on it, type its whole number and press Enter."
                            soon -> "No customer's credit ends within ${CreditBook.SOON} days."
                            else -> "No customer has credit to spend. A note with no name on it opens when its slip is scanned."
                        },
                        15.sp, 500, V.Text2, Modifier.padding(24.dp), lines = 4,
                    )
                }
                items(rows, key = { it.customerId }) { h -> HolderRow(h, (open as? CreditOpen.Of)?.customerId == h.customerId) { vm.pick(h.customerId) } }
            }
        }
        Box(Modifier.width(500.dp).fillMaxHeight().clip(RoundedCornerShape(20.dp)).background(V.Panel)) {
            when (val o = open) {
                null -> T("Pick a customer, or scan a credit note", 16.sp, 600, V.Text2, Modifier.align(Alignment.Center))
                is CreditOpen.Of -> Customer(o, vm, onCustomer, onUse)
                is CreditOpen.Nameless -> Nameless(o.note, vm, onUse)
            }
        }
    }
}

@Composable
private fun HolderRow(h: CreditHolder, on: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (on) V.RowOn else V.Panel).clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            T(listOfNotNull(h.name, h.phone).joinToString(" · ").ifEmpty { "A customer" }, 15.sp, 700)
            T("${h.notes.size} ${if (h.notes.size == 1) "note" else "notes"}" + (h.ends?.let { " · first ends ${CreditBook.day(it)}" } ?: ""), 12.5.sp, 600, if (CreditBook.endsSoon(h.ends)) V.AmberText else V.Text2)
        }
        T(Money.format(h.credit), 16.sp, 800, V.GreenText)
    }
}

@Composable
private fun Customer(o: CreditOpen.Of, vm: CreditNotesViewModel, onCustomer: (String) -> Unit, onUse: (CreditNoteEntity) -> Unit) {
    val (usable, over) = o.notes.partition { vm.refusal(it) == null }
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            T(o.customer?.name ?: "A customer", 22.sp, 800)
            o.customer?.phone?.let { T(it, 15.sp, 600, V.Text2) }
            Row(Modifier.fillMaxWidth()) { T("To spend", 17.sp, 800, V.Text, Modifier.weight(1f)); T(Money.format(usable.sumOf { it.balance }), 17.sp, 800, V.GreenText) }
            Caps("Credit notes")
            if (usable.isEmpty()) T("Nothing left to spend.", 15.sp, 500, V.Text2)
            usable.sortedWith(compareBy<CreditNoteEntity, String?>(nullsLast()) { it.valid_to }.thenBy { it.created_at }).forEach { n -> NoteCard(n, vm, onUse) }
            if (over.isNotEmpty()) {
                Caps("Finished")
                over.take(12).forEach { n ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        T(n.number, 14.sp, 600, V.Text2, Modifier.weight(1f))
                        T(
                            when { n.status == "void" -> "Cancelled"; n.status == "used" || n.balance <= 0 -> "${Money.format(n.amount)}, all spent"; else -> "${Money.format(n.balance)} expired ${n.valid_to?.let { CreditBook.day(it) } ?: ""}" },
                            13.sp, 600, V.Text3,
                        )
                    }
                }
            }
        }
        Column(Modifier.fillMaxWidth().background(V.PanelFoot).padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            VBtn("Put ${o.customer?.name ?: "the customer"} on the sale", Modifier.fillMaxWidth(), V.Green, V.GreenInk, 54.dp, weight = 800, enabled = o.customer != null) { onCustomer(o.customerId) }
            VBtn("Print what they have", Modifier.fillMaxWidth(), height = 46.dp, icon = VI.Print, enabled = usable.isNotEmpty()) { vm.printCredit(o.customerId) }
        }
    }
}

// One note that can be spent: what is left on it, its last day, and what can be done with it.
@Composable
private fun NoteCard(n: CreditNoteEntity, vm: CreditNotesViewModel, onUse: (CreditNoteEntity) -> Unit) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(V.Well).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T(n.number, 15.sp, 700)
                T(CreditBook.lastDay(n.valid_to), 12.5.sp, 600, if (CreditBook.endsSoon(n.valid_to)) V.AmberText else V.Text2)
            }
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T(Money.format(n.balance), 17.sp, 800)
                if (n.balance != n.amount) T("left of ${Money.format(n.amount)}", 12.5.sp, 600, V.Text2)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            VBtn("Use on the sale", Modifier.weight(1f), V.Blue, Color.White, 44.dp) { onUse(n) }
            VBtn("Print again", Modifier.weight(1f), height = 44.dp, icon = VI.Print) { vm.printNote(n) }
        }
    }
}

@Composable
private fun Nameless(n: CreditNoteEntity, vm: CreditNotesViewModel, onUse: (CreditNoteEntity) -> Unit) {
    var naming by remember(n.id) { mutableStateOf(false) }
    val why = vm.refusal(n)
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            T("No customer's name on it", 22.sp, 800)
            T("It belongs to whoever holds the slip. With a name on it, it shows in this list and Pay offers it when that customer is on the sale.", 14.sp, 500, V.Text2, lines = 4)
            if (why == null) NoteCard(n, vm, onUse) else T(why, 15.sp, 700, V.RedText, lines = 3)
        }
        if (why == null) Column(Modifier.fillMaxWidth().background(V.PanelFoot).padding(horizontal = 20.dp, vertical = 12.dp)) {
            VBtn("Put a customer's name on it", Modifier.fillMaxWidth(), V.Green, V.GreenInk, 54.dp, weight = 800) { naming = true }
        }
    }
    if (naming) CustomerPicker(null, what = "credit note", onDismiss = { naming = false }) { id -> naming = false; if (id != null) vm.name(n, id) }
}
