package com.restopos.core.data

import android.content.Context
import androidx.room.withTransaction
import com.restopos.core.common.Uuid7
import com.restopos.core.database.CreditNoteEntity
import com.restopos.core.database.OutboxEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.print.CreditDoc
import com.restopos.core.print.CreditLine
import com.restopos.core.print.CreditNoteDoc
import com.restopos.core.sync.pushNow
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import javax.inject.Inject
import javax.inject.Singleton

// What an exchange's refund keeps for the customer on a credit note: the
// refund writes the note itself, under its own number, in its transaction.
data class NoteSpec(val id: String, val amount: Long, val validTo: String?, val customerId: String?)

// A shop's credit notes on this tablet: found by number to be spent on Pay, or
// by the customer they name. Issuing is the refund's (OrderOps.refund, with a
// NoteSpec); spending takes the balance down in the sale's own transaction
// (TicketRepository.pay), and the server's figure replaces the tablet's on the
// next pull.
@Singleton
class CreditNotes @Inject constructor(
    private val db: TillDatabase,
    private val staff: StaffSession,
    private val docs: DocBuilder,
    @ApplicationContext private val context: Context,
) {
    suspend fun find(number: String): CreditNoteEntity? = db.notes().byNumber(number.trim().uppercase())

    // what a customer can spend today, the note that ends first before the others
    suspend fun usable(customerId: String): List<CreditNoteEntity> = db.notes().usable(customerId, today())

    // Why a note cannot be spent, in words; null when it can. today: yyyy-mm-dd.
    fun refusal(n: CreditNoteEntity?, today: String = today()): String? = when {
        n == null -> "This till does not know that note. Let it sync and try again, or take another payment."
        n.status == "void" -> "Credit note ${n.number} was cancelled by the shop."
        n.status == "used" || n.balance <= 0 -> "Credit note ${n.number} has been used up."
        n.valid_to != null && n.valid_to < today -> "Credit note ${n.number} expired on ${n.valid_to}."
        else -> null
    }

    // A customer's name on a note that has none (the server's "note.name", in
    // web/lib/credit-notes.ts). One that has a name keeps it: only the back
    // office changes whose a note is. It is no money, so it waits for no gate.
    suspend fun name(noteId: String, customerId: String): Result<Unit> = runCatching {
        val n = db.notes().note(noteId) ?: error("That credit note is gone")
        db.withTransaction {
            if (db.notes().name(noteId, customerId) == 0) error("Credit note ${n.number} has a customer's name on it already. The back office can change it.")
            db.outbox().enqueue(OutboxEntity(Uuid7.next(), "note.name", buildJsonObject { put("id", noteId); put("customer_id", customerId) }.toString(), employee_id = staff.id()))
        }
        pushNow(context)
    }

    // ---- paper ----

    // The slip again, for a customer who lost theirs: the same number, and what is left on it now.
    suspend fun printAgain(noteId: String): Result<Unit> = runCatching {
        val n = db.notes().note(noteId) ?: error("That credit note is gone")
        refusal(n)?.let { error(it) }
        val refund = n.refund_id.ifEmpty { null }?.let { db.ops().receipt(it) }
        val from = refund?.refund_of?.let { db.ops().receipt(it) } ?: refund
        val deposit = if (from == null) db.deposits().ofNote(n.id) else null
        docs.printNote(CreditNoteDoc(
            n.number, n.amount, n.valid_to, n.customer_id?.let { db.customers().customer(it)?.name }, from?.number ?: deposit?.number ?: "", n.created_at,
            n.issued_by?.let { db.staff().employee(it)?.name }, if (deposit != null) "From deposit" else "From exchange of",
            left = n.balance.takeIf { it != n.amount }, again = System.currentTimeMillis(),
        )).getOrThrow()
    }

    // Everything the customer has to spend, on one slip.
    suspend fun printCredit(customerId: String): Result<Unit> = runCatching {
        val c = db.customers().customer(customerId) ?: error("That customer is gone")
        val notes = usable(customerId)
        require(notes.isNotEmpty()) { "${c.name} has no credit to spend" }
        docs.printCredit(CreditDoc(c.name, c.phone, System.currentTimeMillis(), staff.current.value?.employee?.name, notes.map { CreditLine(it.number, it.balance, it.valid_to) })).getOrThrow()
    }

    companion object {
        fun today(): String = java.time.LocalDate.now().toString()
    }
}
