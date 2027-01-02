package com.restopos.windows

// The Today page: its look at the shapes of screen it is drawn on, and its
// figures read from receipts of today and of a week ago.

import com.restopos.core.data.TodayFigures
import com.restopos.core.database.ReceiptEntity
import com.restopos.core.database.ReceiptLineEntity
import com.restopos.core.database.ReceiptPaymentEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import com.restopos.feature.today.TodayReport
import com.restopos.feature.today.TodayUi
import com.restopos.windows.Walk.openTheDay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

class TodayTest {
    private fun week(vararg h: Pair<Int, Long>) = h.toMap()
    // the owner's own day, as they sent it: one sale after midnight, one before the next
    private val late = TodayUi(
        loaded = true, net = 2_129_750, gross = 3_198_250, refunded = 1_068_500, refunds = 3, checks = 9, lastSale = "23:41", weekday = "Saturday", retail = true,
        hours = TodayFigures.hours(23, week(1 to 1_843_750, 23 to 286_000), mapOf(1 to 7, 23 to 2), emptyMap()),
        paid = TodayFigures.shares(mapOf("Cash" to 1_843_750L, "On account" to 286_000L)),
        top = listOf("Basmati rice, loose" to 14_350L, "Denim jacket, M" to 5000L, "Woven basket" to 4000L, "Linen shirt, S / Navy" to 2000L, "Ceramic mug, Blue" to 1000L),
    )
    private val busy = TodayUi(
        loaded = true, net = 4_286_000, gross = 4_411_000, refunded = 125_000, refunds = 1, checks = 57, lastSale = "14:52", before = 3_790_000, weekday = "Saturday", covers = 131, openDue = 684_500, openCount = 6,
        hours = TodayFigures.hours(14, week(8 to 90_000, 9 to 210_000, 10 to 340_000, 11 to 560_000, 12 to 1_290_000, 13 to 1_310_000, 14 to 486_000), mapOf(12 to 17, 13 to 19, 14 to 6), week(8 to 120_000, 9 to 180_000, 10 to 300_000, 11 to 610_000, 12 to 1_120_000, 13 to 980_000, 14 to 700_000, 15 to 260_000, 18 to 540_000, 19 to 1_340_000, 20 to 1_460_000, 21 to 820_000)),
        paid = TodayFigures.shares(mapOf("Cash" to 1_900_000L, "Card" to 1_650_000L, "Juice" to 736_000L)),
        channels = TodayFigures.shares(mapOf("Dine in" to 2_700_000L, "Takeaway" to 1_100_000L, "Delivery" to 486_000L)),
        top = listOf("Mine frite spécial" to 48_000L, "Grillade" to 31_000L, "Alouda" to 30_000L, "Boulettes" to 22_000L, "Riz cantonais" to 9000L),
    )
    private val none = TodayUi(loaded = true, weekday = "Saturday", retail = true, hours = TodayFigures.hours(8, emptyMap(), emptyMap(), emptyMap()))
    // amounts as long as they come, an hour that gave back more than it took
    private val huge = busy.copy(
        net = 1_234_567_890, gross = 1_290_000_000, refunded = 55_432_110, refunds = 128, checks = 12_480, before = 98_000_000, covers = 20_431, openDue = 1_234_567_890, openCount = 312, weekday = "Wednesday",
        hours = TodayFigures.hours(23, (0..23).associateWith { if (it == 9) -55_432_110L else it * 4_000_000L }, (0..23).associateWith { 99 }, (0..23).associateWith { 46_000_000L }),
        paid = TodayFigures.shares(mapOf("Cash" to 1_000_000_000L, "MCB Juice" to 234_567_890L, "Bank card" to 200L, "Gift voucher" to -1_250_000L)),
    )
    private val loss = none.copy(net = -1_068_500, refunded = 1_068_500, refunds = 3, before = 250_000, hours = TodayFigures.hours(11, mapOf(10 to -1_068_500L), emptyMap(), mapOf(10 to 250_000L)), paid = TodayFigures.shares(mapOf("Cash" to -1_068_500L)))

    private fun look(name: String, ui: TodayUi, w: Int, h: Int, light: Boolean = false, work: Hand.() -> Unit = {}) {
        val c = Demo.till("today-$name", !ui.retail) { it.get<SessionStore>().setLightMode(light) }
        Hand.at(c, "today-$name", w, h, { TillLook(c) { TodayReport(ui, "Sat 2 Jan") } }) {
            shot("top"); assertEquals("cut short", emptyList<String>(), cut())
            work()
            wheel(w / 2f, h / 2f, 30f); shot("end"); assertEquals("cut short", emptyList<String>(), cut())
        }
    }

    @Test fun late() = look("late", late, 1920, 1100)
    @Test fun small() = look("small", late, 1024, 600) { click(900f, 300f); wait(); shot("hour") }
    @Test fun busy() = look("busy", busy, 1366, 700)
    @Test fun light() = look("light", busy, 1366, 700, light = true)
    @Test fun upright() = look("upright", busy, 800, 1280)
    @Test fun none() = look("none", none, 1366, 700)
    @Test fun huge() = look("huge", huge, 1067, 600)
    @Test fun loss() = look("loss", loss, 1366, 700, light = true)
    // Narrower than the till ever draws it: one panel under the other, as on a phone
    @Test fun narrow() {
        val c = Demo.till("today-narrow", true)
        Hand.at(c, "today-narrow", 412, 900, { com.restopos.core.ui.PosTheme { TodayReport(huge, "Sat 2 Jan") } }) {
            shot("top"); wheel(200f, 500f, 6f); shot("middle"); assertEquals("cut short", emptyList<String>(), cut()); wheel(200f, 500f, 30f); shot("end"); assertEquals("cut short", emptyList<String>(), cut())
        }
    }

    // From the receipts themselves to the page: refunds come off, last week is only up to now, the week's other days are nowhere
    @Test fun figures() {
        val till = Walk.till("today", false); val parts = Injector.main!!
        runBlocking {
            val db = parts.get<TillDatabase>(); val s = parts.get<SessionStore>()
            val tenant = s.tenantId()!!; val store = s.storeId()!!; val device = s.deviceId()!!
            val cash = db.ops().allPaymentTypes().first { it.kind == "cash" }.id
            fun at(daysAgo: Long, t: LocalTime) = LocalDate.now().minusDays(daysAgo).atTime(t).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
            suspend fun put(n: Int, type: String, total: Long, time: Long, qty: Int) {
                db.receipts().insertReceipt(ReceiptEntity("r$n", tenant, store, device, "t$n", "X-$n", type, total = total, device_time = time))
                db.receipts().insertLines(listOf(ReceiptLineEntity("l$n", tenant, "r$n", "Loose rice", 10_000, qty)))
                db.receipts().insertPayments(listOf(ReceiptPaymentEntity("p$n", tenant, "r$n", cash, total)))
            }
            put(1, "sale", 100_000, at(0, LocalTime.MIDNIGHT), 350)
            put(2, "sale", 50_000, at(0, LocalTime.MIDNIGHT), 300)
            put(3, "refund", 30_000, at(0, LocalTime.MIDNIGHT), 300)
            put(4, "sale", 80_000, at(7, LocalTime.MIDNIGHT), 1000)
            put(5, "sale", 990_000, at(6, LocalTime.MIDNIGHT), 1000) // the day after last week's
            put(6, "sale", 770_000, at(8, LocalTime.of(23, 59)), 1000) // and the day before it
        }
        Hand.at(till, "today-figures") {
            openTheDay(); tap("Today", first = true); until("+50%"); wait(600); shot("today")
            listOf("Rs 1,200.00", "Rs 1,500.00", "-Rs 300.00", "Rs 800.00", "Rs 600.00", "0.65 sold", "100%").forEach { assertTrue("$it is not in ${all()}", all().any { w -> it in w }) }
            tap("Reports", first = false); until("Sales Summary")
        }
    }
}
