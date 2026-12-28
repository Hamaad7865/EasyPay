@file:Suppress("UNUSED_PARAMETER", "unused")
package com.restopos.core.mra

import android.content.Context
import com.restopos.core.data.Calc
import com.restopos.core.data.PosSettings
import com.restopos.core.data.RefundCalc
import com.restopos.core.database.DeviceEntity
import com.restopos.core.database.MraCounts
import com.restopos.core.database.MraInvoiceEntity
import com.restopos.core.database.ReceiptLineEntity
import com.restopos.core.database.StoreEntity
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.time.ZoneId
import javax.inject.Inject
import javax.inject.Singleton

// The Windows till has no MRA e-invoicing (the owner's decision). These stand
// where the Android till's MRA parts are, and send nothing.
//
// A business that is on the MRA must not take a payment here: its sale would
// be missing from what the MRA was told, with nothing to show it. So a sale
// or a refund of such a business is refused, in words, before anything is
// written, and the strip along the top says so from the start.
@Singleton
class MraIssuer @Inject constructor() {
    sealed interface Prepared
    data object Skip : Prepared
    data class Refused(val why: String) : Prepared
    class Ready(val entity: MraInvoiceEntity, val device: DeviceEntity) : Prepared

    suspend fun sale(
        settings: PosSettings, device: DeviceEntity, store: StoreEntity, receiptId: String, number: String, now: Long,
        lineIds: List<String>, totals: Calc.Totals, paid: List<Pair<String, Long>>, cashier: String?,
    ): Prepared = answer(settings)

    suspend fun refund(
        settings: PosSettings, device: DeviceEntity, store: StoreEntity, receiptId: String, number: String, now: Long,
        origId: String, origNumber: String, origDiscount: Long, origService: Long, origLines: List<ReceiptLineEntity>,
        back: List<Triple<String, Int, RefundCalc.Parts>>?, whole: Boolean, reason: String, paid: List<Pair<String, Long>>, cashier: String?,
    ): Prepared = answer(settings)

    private fun answer(settings: PosSettings): Prepared = if (settings.mraOn) Refused(MraBanner.NOT_HERE) else Skip
}

@Singleton
class MraLogin @Inject constructor() {
    data class State(val username: String?, val areaCode: String?, val until: Long?, val refused: String?)
    val state: StateFlow<State> = MutableStateFlow(State(null, null, null, null))
}

@Singleton
class MraSender @Inject constructor() {
    val problem: StateFlow<String?> = MutableStateFlow(null)
    val environment: StateFlow<String?> = MutableStateFlow(null)
    suspend fun tick() {}
    suspend fun sendNow(budgetMs: Long = 0) {}
}

object MraWork {
    fun start(context: Context) {}
    fun soon(context: Context, delayMs: Long) {}
    fun stop(context: Context) {}
}

object MraBanner {
    data class Say(val text: String, val red: Boolean)
    const val NOT_HERE = "This business is on the MRA. The Windows till does not send invoices to the MRA: take this payment on an Android till."
    fun testAtMra(mode: String, environment: String?): Boolean = false
    fun say(mraOn: Boolean, hasLogin: Boolean, refused: String?, problem: String?, counts: MraCounts?, now: Long, zone: ZoneId = ZoneId.systemDefault(), testAtMra: Boolean = false): Say? =
        if (mraOn) Say("This business is on the MRA. The Windows till does not send invoices to the MRA, so payments and refunds are taken on an Android till.", true) else null
}
