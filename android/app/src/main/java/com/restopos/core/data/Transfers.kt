package com.restopos.core.data

import com.restopos.core.database.TillDatabase
import com.restopos.core.network.ApiClient
import com.restopos.core.network.ApiError
import com.restopos.core.network.AuthRequired
import com.restopos.core.network.dto.BranchStock
import com.restopos.core.network.dto.TransferBoard
import com.restopos.core.sync.SessionStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import javax.inject.Inject
import javax.inject.Singleton

// This branch and the others: what they hold, what is on its way between
// them, and who asked whom (server 0163). None of it is in the tablet's own
// database. It is asked of the server when a screen shows it, because a
// figure from another shop is only worth having fresh, and it is changed
// through the one place such a change leaves the tablet (ServiceRepository.ask).
@Singleton
class Transfers @Inject constructor(
    private val db: TillDatabase,
    private val session: SessionStore,
    private val staff: StaffSession,
    private val service: ServiceRepository,
    private val api: ApiClient,
) {
    // A shop with two branches or more, on a till that is linked to the server: the rest never see any of this.
    val many: Flow<Boolean> = combine(db.catalog().storeCountFlow(), db.ops().settingsFlow()) { n, s ->
        val p = PosSettings.parse(s)
        n > 1 && p.retail && !p.alone
    }.distinctUntilChanged()

    private val _board = MutableStateFlow<TransferBoard?>(null)
    // the last answer, kept while the next is waited for
    val board: StateFlow<TransferBoard?> = _board

    // Stock check's "Ask for it", handed to the Transfers tab: taken there once.
    class Wanted(val branch: String, val item: String, val variant: String)
    val wanted = MutableStateFlow<Wanted?>(null)

    private suspend fun store() = session.storeId() ?: error("This till is not set up for a store yet.")

    // Asks the server, and says in words why it could not be asked.
    private suspend fun <A> read(what: suspend () -> A): Result<A> = try {
        Result.success(what())
    } catch (e: CancellationException) {
        throw e
    } catch (e: java.io.IOException) {
        Result.failure(IllegalStateException("This needs a connection. Try again when the tablet is online."))
    } catch (e: AuthRequired) {
        Result.failure(IllegalStateException("This tablet has to be signed in again before it can ask about the other branches."))
    } catch (e: ApiError) {
        Result.failure(IllegalStateException(when (e.status) {
            ApiClient.UPDATE_REQUIRED -> "This till has to be updated first."
            404 -> "The server has to be updated before a till can see the other branches."
            else -> "The server could not say just now. Try again in a moment."
        }))
    } catch (e: Exception) {
        Result.failure(IllegalStateException(e.message ?: "The server could not say just now. Try again in a moment."))
    }

    suspend fun load(): Result<Unit> = read { _board.value = api.transfers(store()) }
    suspend fun otherStock(item: String): Result<List<BranchStock>> = read { api.otherStock(store(), item).branches }

    // Asking and receiving are for whoever receives deliveries, and for whoever may change stock.
    fun inPermission(): String = if (!staff.can(RECEIVE) && staff.can(ADJUST)) ADJUST else RECEIVE

    private suspend fun change(type: String, payload: kotlinx.serialization.json.JsonObject) {
        service.ask(type, TransferForm::refused, payload)
        // the list as it stands now; what could not be read again is read when the tab is next opened
        load()
    }

    suspend fun ask(p: TransferForm.Paper, approver: StaffMember?): Result<Unit> = runCatching {
        val perm = inPermission()
        staff.allow(perm, "ask another branch for stock", approver)
        TransferForm.problem(p)?.let { error(it) }
        change("transfer.ask", StockPayloads.transferAsk(p, store(), staff.approvedBy(perm, approver)))
    }

    suspend fun send(p: TransferForm.Paper, approver: StaffMember?): Result<Unit> = runCatching {
        staff.allow(ADJUST, "send stock to another branch", approver)
        TransferForm.problem(p)?.let { error(it) }
        change("transfer.send", StockPayloads.transferSend(p, store(), staff.approvedBy(ADJUST, approver)))
    }

    suspend fun receive(id: String, got: List<Pair<String, Int>>, approver: StaffMember?): Result<Unit> = runCatching {
        val perm = inPermission()
        staff.allow(perm, "receive stock from another branch", approver)
        change("transfer.receive", StockPayloads.transferReceive(id, got, staff.approvedBy(perm, approver)))
    }

    // Called back by the branch that sent it, while nobody has received it.
    suspend fun callBack(id: String, approver: StaffMember?): Result<Unit> = runCatching {
        staff.allow(ADJUST, "call a transfer back", approver)
        change("transfer.cancel", StockPayloads.transferCancel(id, staff.approvedBy(ADJUST, approver)))
    }

    suspend fun decline(request: String, why: String, approver: StaffMember?): Result<Unit> = runCatching {
        staff.allow(ADJUST, "answer another branch", approver)
        change("transfer.ask_close", StockPayloads.transferAskClose(request, "declined", why, staff.approvedBy(ADJUST, approver)))
    }

    suspend fun takeBack(request: String, approver: StaffMember?): Result<Unit> = runCatching {
        val perm = inPermission()
        staff.allow(perm, "take a request back", approver)
        change("transfer.ask_close", StockPayloads.transferAskClose(request, "cancelled", "", staff.approvedBy(perm, approver)))
    }

    companion object {
        const val RECEIVE = "stock.receive"
        const val ADJUST = "stock.adjust"
    }
}
