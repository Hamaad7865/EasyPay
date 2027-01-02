package com.restopos.windows

// The till walked through as its people use it, with no screen: a sale, an
// exchange, a table and its kitchen, the day closed, every page, the light
// look, several window sizes. Photographs are in build/shots.

import com.restopos.windows.Walk.menu
import com.restopos.windows.Walk.openTheDay
import com.restopos.windows.Walk.settings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShopSaleTest {
    @Test fun sale() { val paper = Paper(); Hand.at(Walk.till("shop", false, paper), "shop") {
        openTheDay()
        tap("Ceramic mug, Blue"); tap("Cotton scarf, Red"); tap("Linen shirt"); tap("Navy"); shot("variants"); tap("Add S / Navy"); shot("sale")
        tap("Pay"); wait(800); shot("pay")
        tap("Cash"); keys("2500"); shot("cash")
        tap("Charge", part = true); wait(1500); shot("done")
        until("Next sale"); assertTrue(all().toString(), all().any { "Rs 300.00" in it })
        listOf("Ceramic mug, Blue", "Linen shirt, S / Navy", "TOTAL", "2,200.00", "300.00", "Aisha").forEach { assertTrue("$it is not on the receipt: ${paper.words()}", it in paper.words()) }
        tap("Next sale"); tap("Receipts", first = true); wait(500); shot("receipts"); tap("DM-T1-000001"); wait(500); shot("receipt")
        tap("Exchange"); wait(400); shot("exchange"); tap("Exchange"); wait(800); shot("exchanging")
        scan("2000000003016"); scan("2000000003016"); shot("scanned"); until("S / White"); until("Rs 2,580.00")
        tap("Pay"); wait(600); assertTrue(all().toString(), all().any { "380.00" in it })
        // a code scanned here is no amount of money; one typed is, and Enter on it is nothing
        scan("2000000003023"); assertTrue("the scan was typed as money: " + all(), all().count { it == "Rs 0.00" } >= 2)
        keys("400"); until("Rs 20.00"); tap("Charge", part = true); until("Exchange complete"); wait(800); shot("exchanged")
        listOf("DM-T1-R000002", "Exchange, to the new sale", "DM-T1-000003", "Returned goods").forEach { assertTrue("$it was not printed", it in paper.words()) }
    } }
}
class GiftReceiptTest {
    private fun Hand.printed(paper: Paper, words: String) { repeat(60) { if (words in paper.words()) return; wait(120) }; lost("\"$words\" was not printed: ${paper.words()}") }
    private fun gifts() = com.restopos.windows.Injector.main!!.get<com.restopos.core.database.TillDatabase>().gifts()

    // Two things bought, one of them given away: its slip has no price, and brings back that one alone, for other goods only
    @Test fun gift() { val paper = Paper(); Hand.at(Walk.till("gift", false, paper), "gift-receipt", 1280, 760) {
        openTheDay(); tap("Ceramic mug, Blue"); tap("Cotton scarf, Red"); tap("Pay"); wait(600)
        tap("Exact"); tap("Charge", part = true); until("Payment complete"); wait(600); shot("done")
        tap("Gift receipt"); until("Take off what is not part of this gift."); shot("which")
        val before = paper.words().length
        val mug = place("Ceramic mug, Blue"); val less = placeOf("−") { it.y in mug.y - 20..mug.y + 20 } ?: lost("no − beside the mug")
        click(less.x, less.y); wait(); until("0 of 1"); tap("Print gift receipt"); printed(paper, "GIFT RECEIPT"); printed(paper, "Bring this receipt to exchange."); wait(800)
        val slip = paper.words().substring(before)
        val code = Regex("GR[2-9A-Z]{8}").find(slip)?.value ?: lost("no number on $slip")
        assertTrue(slip, "1 x Cotton scarf, Red" in slip && "Last exchange date" in slip && "DM-T1-000001" in slip)
        assertFalse("more than the gift, or a price, is on it: $slip", "Ceramic mug" in slip || "Rs" in slip || ".00" in slip)
        tap("Next sale"); wait(500)
        scan("GR22222222"); until("does not know gift receipt GR22222222"); wait(4500)
        scan(code); until("Gift receipt $code"); wait(400); shot("scanned")
        assertTrue(all().toString(), has("Cotton scarf, Red") && !has("Ceramic mug, Blue") && !has("Refund"))
        tap("Exchange"); until("Exchange · DM-T1-000001"); shot("exchanging")
        tap("Ceramic mug, Blue"); wait(400); shot("worth-less"); gone("Give back")
        assertTrue(all().toString(), has("Still to add") && has("Rs 270.00") && has("Add more to exchange"))
        tap("Linen shirt"); tap("Navy"); tap("Add S / Navy"); wait(500); tap("Pay"); wait(600); shot("pay")
        tap("Exact"); tap("Charge", part = true); until("Exchange complete"); wait(800)
        assertEquals("used", kotlinx.coroutines.runBlocking { gifts().byCode(code) }?.status)
        tap("Next sale"); wait(500)
        scan(code); until("Everything on this gift receipt has already come back."); shot("twice"); assertFalse(all().toString(), "Exchange" in all())
    } }

    // The shop gives none for reduced goods, has its own conditions, and cancelled one of its slips
    @Test fun settings() { val paper = Paper(); val till = Walk.till("gift-set", false, paper)
        val db = com.restopos.windows.Injector.main!!.get<com.restopos.core.database.TillDatabase>()
        kotlinx.coroutines.runBlocking {
            val was = db.ops().settings()!!
            val tenant = com.restopos.windows.Injector.main!!.get<com.restopos.core.sync.SessionStore>().tenantId()!!
            db.ops().upsertSettings(com.restopos.core.database.SettingsEntity(tenant, was.trim().dropLast(1) + ""","giftDays":30,"giftDiscounted":"no","giftNote":"Tags must be on."}"""))
        }
        Hand.at(till, "gift-settings", 1280, 760) {
            openTheDay(); tap("Cotton scarf, Red"); tap("Pay"); wait(600); tap("Exact"); tap("Charge", part = true); until("Payment complete"); wait(600)
            tap("Gift receipt"); until("No prices are printed"); tap("Print gift receipt"); printed(paper, "Tags must be on."); wait(800)
            assertTrue(paper.words(), java.time.LocalDate.now().plusDays(30).format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy")) in paper.words())
            val code = Regex("GR[2-9A-Z]{8}").find(paper.words())!!.value
            kotlinx.coroutines.runBlocking { db.gifts().upsert(listOf(db.gifts().byCode(code)!!.copy(status = "void", void_reason = "Slip lost"))) }
            tap("Next sale"); wait(500); scan(code); until("cancelled: Slip lost"); shot("cancelled"); assertFalse(all().toString(), "Exchange" in all())
        }
    }
}
class CreditNotesTest {
    private fun Hand.printed(paper: Paper, words: String) { repeat(60) { if (words in paper.words()) return; wait(120) }; lost("\"$words\" was not printed: ${paper.words()}") }

    // Anjali has two notes and an expired one, Ravi one, and one names nobody: who has what, a slip again, a name put on, and a sale paid by two notes
    @Test fun credit() { val paper = Paper(); val till = Walk.till("credit", false, paper)
        val db = Injector.main!!.get<com.restopos.core.database.TillDatabase>()
        val s = Injector.main!!.get<com.restopos.core.sync.SessionStore>()
        fun <T> db(work: suspend () -> T): T = kotlinx.coroutines.runBlocking { work() }
        fun day(n: Long) = java.time.LocalDate.now().plusDays(n).toString()
        db {
            val tenant = s.tenantId()!!; val store = s.storeId()!!; val device = s.deviceId()!!
            db.customers().upsert(listOf(com.restopos.core.database.CustomerEntity("c-anjali", tenant, "Anjali Devi", "5777 1234"), com.restopos.core.database.CustomerEntity("c-ravi", tenant, "Ravi Teeluck", "5912 0000")))
            fun note(id: String, no: String, amount: Long, left: Long, who: String?, ends: String?, status: String = "open") =
                com.restopos.core.database.CreditNoteEntity(id, tenant, store, device, "DM-T1-CN$no", amount, left, "", who, ends, status)
            db.notes().upsert(listOf(
                note("n1", "000101", 20000, 15000, "c-anjali", day(12)), note("n2", "000102", 50000, 50000, "c-anjali", null), note("n3", "000103", 9000, 9000, "c-anjali", day(-3)),
                note("n4", "000104", 30000, 30000, "c-ravi", day(90)), note("n5", "000105", 12500, 12500, null, null),
            ))
        }
        Hand.at(till, "credit-notes", 1280, 760) {
            fun more(rung: Boolean = false) { val at = place("Sale"); click(if (rung) 1199f else 1243f, at.y); wait(500) }
            openTheDay(); more(); shot("more"); tap("Credit notes"); until("2 customers have Rs 950.00"); shot("list")
            assertFalse("a note that names nobody is listed: " + all(), has("CN000105") || has("125.00"))
            tap("Ending within 30 days"); until("1 customer has Rs 650.00"); tap("Ending within 30 days")
            tap("Anjali Devi · 5777 1234"); until("To spend"); shot("customer")
            assertTrue(all().toString(), has("12 days left") && has("left of Rs 200.00") && has("Rs 90.00 expired"))
            tap("Print what they have"); printed(paper, "TO SPEND"); printed(paper, "650.00")
            tap("Print again", first = true); printed(paper, "LEFT ON IT"); printed(paper, "Printed again"); wait(500)
            // the slip with no name: by its number, then it is Ravi's
            scan("DM-T1-CN000105"); until("No customer's name on it"); shot("nameless")
            tap("Put a customer's name on it"); wait(500); tap("Ravi Teeluck", part = true); until("is in Ravi Teeluck's name"); until("Rs 425.00"); shot("named")
            assertEquals(1, db { db.notes().waitingName("n5") }); assertEquals("c-ravi", db { db.notes().note("n5") }?.customer_id)
            // a sale of Rs 590 for Anjali: both her notes, the one that ends first before the other
            tap("Anjali Devi · 5777 1234"); tap("Put Anjali Devi on the sale"); until("Rs 650.00 credit"); tap("Cotton scarf, Red"); wait(400); shot("sale")
            tap("Pay"); until("Anjali Devi has Rs 650.00 on 2 notes"); wait(400); shot("pay")
            tap("Credit note"); wait(400); shot("notes"); tap("Use them all", part = true); wait(600); shot("used")
            repeat(60) { if (com.restopos.core.ui.Toaster.text.value != null) wait(150) }; wait(600) // what it said of the two notes lies over the button, and takes a moment to fade
            tap("Record · paid by credit note"); until("Payment complete"); wait(600); shot("done")
            assertEquals(listOf(0L to "used", 6000L to "open"), db { listOf("n1", "n2").map { db.notes().note(it)!!.let { n -> n.balance to n.status } } })
            tap("Next sale"); wait(500)
            // used from the screen, on a sale that is rung up already
            tap("Ceramic mug, Blue"); more(rung = true); tap("Credit notes"); tap("Ravi Teeluck · 5912 0000"); wait(400); tap("Use on the sale", first = true); until("Ravi Teeluck has Rs 125.00"); until("Charge Rs 20.00"); shot("from-the-screen")
        }
    }
}
class RestaurantOrderTest {
    @Test fun order() { val paper = Paper(); Hand.at(Walk.till("rest", true, paper), "restaurant") {
        openTheDay(); tap("2"); tap("3"); wait(500); shot("order")
        tap("Home"); tap("Ceramic mug, Blue"); wait(400); shot("item"); tap("Food"); tap("Rum raisin chocolate"); shot("lines")
        tap("Send to kitchen", part = true); wait(800); shot("sent")
        tap("Kitchen"); wait(); shot("kitchen")
        tap("Tables"); tap("2"); shot("table")
        tap("Pay", part = false); wait(600); shot("pay"); keys("1000"); tap("Charge", part = true)
        until("Print a receipt for this payment?"); shot("asked"); tap("Yes, print"); wait(1200); shot("done")
        assertTrue(paper.words(), "560.00" in paper.words() && "440.00" in paper.words())
        tap("Done", part = true); wait(800); shot("after")
        tap("Receipts", first = true); wait(500); tap("DM-T1-000001"); wait(500); shot("receipt")
        menu("Cash drawer"); keys("2060"); shot("counted"); tap("Close the day & print Z report"); wait(800); shot("close"); 
        tap("Close the day & print Z report"); until("Drawer balanced"); until("Day closing no. 1 done"); shot("closed")
        listOf("DAY CLOSING (Z)", "2,060.00", "560.00").forEach { assertTrue("$it is not on the Z report", it in paper.words()) }
    } }
}
class ShopPagesTest {
    @Test fun pages() { Hand.at(Walk.till("shop2", false), "shop-pages") {
        openTheDay()
        listOf("Receipts", "Customers", "Products & stock", "Today").forEach { tap(it, first = true); wait(500); shot(it) }
        listOf("Stock check", "Print labels", "Stock", "Reports", "Cash drawer").forEach { menu(it); shot("menu-$it") }
        tap("More", first = true)
        assertEquals(listOf("This till", "Notifications", "Cash drawer", "Reports", "Payments", "Taxes", "Discounts", "Staff", "Roles", "Receipt", "Deposits", "Accounts", "Loyalty", "Printers", "Label printer", "Scanners", "Display", "Support", "Help"), settings())
    } }
}
class RestaurantPagesTest {
    @Test fun pages() { Hand.at(Walk.till("rest2", true), "restaurant-pages") {
        openTheDay()
        click(45f, 39f); wait(); wheel(150f, 600f, 20f); shot("menu"); back()
        listOf("Quick sale", "Board", "Kitchen", "Bookings", "Orders", "Receipts").forEach { tap(it, first = true); wait(400); shot(it) }
        listOf("Today’s sales", "Reports", "Customers", "Cash drawer").forEach { menu(it); shot("menu-$it") }
        menu("Settings"); assertEquals(listOf("This till", "Notifications", "Cash drawer", "Reports", "Payments", "Taxes", "Discounts", "Staff", "Roles", "Receipt", "Loyalty", "Printers", "Scanners", "Display", "Support", "Help"), settings())
    } }
}
class LightTest {
    @Test fun shop() { Hand.at(Walk.till("shop3", false, light = true), "shop-light") {
        shot("start"); openTheDay(); tap("Ceramic mug, Blue"); shot("sell"); tap("Pay"); wait(600); shot("pay")
    } }
    @Test fun restaurant() { Hand.at(Walk.till("rest3", true, light = true), "restaurant-light") { openTheDay(); shot("tables"); tap("2"); tap("3"); wait(500); shot("order") } }
}
class SizesTest {
    private fun at(w: Int, h: Int, restaurant: Boolean) = Hand.at(Walk.till("size$w", restaurant), "size-$w", w, h) {
        tap("Clock in/out"); tap("Aisha"); keys("4821"); tap("Look only"); wait(800); shot("in")
    }
    @Test fun small() = at(1024, 768, false)
    @Test fun large() = at(1920, 1032, false)
    @Test fun smallest() = at(944, 561, true)
}
// The till fits itself to the window: the shapes of screen a shop may have, through a sale to its payment.
object Shape {
    fun at(w: Int, h: Int, restaurant: Boolean) = Hand.at(Walk.till("shape$w", restaurant), "shape-${w}x$h", w, h) {
        shot("start"); openTheDay()
        if (restaurant) tap("Quick sale") else wait(300)
        shot("sell"); tap("Ceramic mug, Blue".takeIf { !restaurant } ?: "Cotton scarf, Red"); shot("line")
        tap("Pay"); wait(600); shot("pay")
        // a message of the test before this one may lie over the button for a moment
        repeat(40) { if (all().any { "went to no printer" in it }) wait(250) }
        tap("Exact"); tap("Charge", part = true); until("Payment complete"); shot("done")
    }
}
class ShapesWideTest {
    @Test fun laptop() = Shape.at(1366, 700, true)
    @Test fun laptopShop() = Shape.at(1367, 700, false)
    @Test fun ultrawide() = Shape.at(2560, 1040, true)
    @Test fun ultrawideShop() = Shape.at(2561, 1040, false)
    @Test fun tiny() = Shape.at(800, 560, true)
    @Test fun tinyShop() = Shape.at(801, 560, false)
}
class ShapesLargeTest {
    @Test fun fullHdShop() = Shape.at(1920, 1032, false)
    @Test fun square() = Shape.at(1280, 1000, true)
    @Test fun squareShop() = Shape.at(1281, 1000, false)
    @Test fun fourK() = Shape.at(3840, 2100, true)
    @Test fun fourKShop() = Shape.at(3841, 2100, false)
}
class ShapesUprightTest {
    @Test fun sizes() {
        fun ok(w: Int, h: Int) { val k = fit(w.toFloat(), h.toFloat()); assertTrue("$w x $h leaves ${w / k} x ${h / k}", w / k >= 1066 && h / k >= 599) }
        listOf(1280 to 720, 1366 to 700, 1024 to 768, 1920 to 1032, 1920 to 1152, 3840 to 2100, 3440 to 1400, 1080 to 1880, 1200 to 1880, 960 to 1040, 768 to 1366, 800 to 600, 656 to 480).forEach { (w, h) -> ok(w, h) }
        // the owner's laptop: a quarter smaller than on a tablet; and whatever is chosen, the screens keep their room
        assertTrue(fit(1280f, 760f) == 0.9f)
        Zoom.steps.forEach { z -> val k = fit(1280f, 760f, z / 100f); assertTrue("$z%", 1280 / k >= 1066 && 760 / k >= 599) }
    }
    @Test fun chosen() = try {
        Hand.at(Walk.till("zoom", true), "zoom", 1280, 760) {
            openTheDay(); tap("Quick sale"); tap("Cotton scarf, Red"); shot("usual")
            menu("Settings"); seek("Display", 150f, 500f); tap("Display"); wait(400); shot("display"); tap("+"); until("110%"); shot("larger"); tap("−"); tap("−"); until("90%"); shot("smaller")
        }
        fun key(id: Int, code: Int, c: Char) = Zoom.key(java.awt.event.KeyEvent(java.awt.Label(), id, 0, java.awt.event.InputEvent.CTRL_DOWN_MASK, code, c))
        assertTrue(key(401, java.awt.event.KeyEvent.VK_ADD, '+') && Zoom.percent == 100 && !key(401, java.awt.event.KeyEvent.VK_V, 'v'))
    } finally { Zoom.set(100) }
    @Test fun upright() = Shape.at(1080, 1880, true)
    @Test fun uprightShop() = Shape.at(1081, 1880, false)
    @Test fun half() = Shape.at(960, 1040, true)
    @Test fun halfShop() = Shape.at(961, 1040, false)
}
class CustomerScreenTest {
    @Test fun cable() {
        val c = Walk.till("cable", false)
        Hand.at(c, "cable-till") { openTheDay(); tap("Ceramic mug, Blue"); Hand.at(c, "cable", 1280, 800, { com.restopos.feature.display.CablePicture() }) { until("Ceramic mug, Blue"); until("Rs 320.00"); shot("customer") } }
    }
}
class MorePagesTest {
    @Test fun shop() = Hand.at(Walk.till("more", false), "more-shop") {
        openTheDay()
        val dots = place("Sale"); click(1320f, dots.y); wait(500); shot("more")
        tap("Deposits", part = true); wait(600); shot("deposits")
        tap("Sell", first = true); wait(400); click(1320f, dots.y); wait(500); tap("ccounts", part = true); wait(600); shot("accounts"); tap("Sell", first = true)
        tap("Products & stock"); wait(400); tap("Promotions"); wait(600); shot("promotions")
        tap("Products & stock"); wait(400); wheel(600f, 600f, 5f); tap("Linen shirt"); wait(600); shot("product"); back()
        tap("New product"); wait(500); shot("new-product"); back()
        tap("Customers", first = true); tap("New customer"); wait(500); shot("new-customer")
        type("Priya", 1); shot("customer-typed")
    }
    @Test fun restaurant() = Hand.at(Walk.till("more-r", true), "more-restaurant") {
        openTheDay()
        menu("Menu & stock"); shot("menu-stock"); menu("Reports"); shot("reports")
        tap("Bookings"); tap("New booking"); wait(500); shot("booking"); back()
        tap("Board"); tap("New takeaway"); wait(500); shot("takeaway"); back()
        tap("Tables", first = true); tap("1"); tap("2", first = false); wait(500); shot("order")
        tap("Ceramic mug, Blue".let { "Cotton scarf, Red" }); tap("Denim jacket, M"); tap("Split"); wait(600); shot("split")
    }
    // Table 1 pays its check in two, then has another order: one line that opens to its bills, and one of its own
    // Each check paid asks for its receipt, and the last answer brings the master receipt.
    @Test fun splitReceipts() { val paper = Paper(); Hand.at(Walk.till("bills", true, paper), "split-receipts", 1280, 760) {
        fun quiet() { repeat(40) { if (all().any { "went to no printer" in it }) wait(250) } }
        fun pay() { wait(600); quiet(); tap("Exact"); tap("Charge", part = true) }
        fun check(n: Int) { val at = placeOf("Pay") { it.y > 300f && it.x > (n - 1) * 340f && it.x < n * 340f } ?: lost("check $n cannot be paid"); click(at.x, at.y); pay() }
        fun seat() { tap("Tables"); wait(500); tap("1"); tap("2", first = false); wait(500) }
        fun printed(words: String) { repeat(60) { if (words in paper.words()) return; wait(120) }; lost("\"$words\" was not printed: ${paper.words()}") }
        openTheDay(); seat()
        tap("Cotton scarf, Red"); tap("Denim jacket, M"); tap("Split"); wait(600)
        tap("Denim jacket, M"); tap("Check 2"); wait(400)
        check(2); until("Print a receipt for this payment?"); shot("asked"); assertFalse("printed before the answer", "DM-T1-000001" in paper.words())
        tap("Yes, print"); printed("DM-T1-000001"); until("Nothing on this check yet"); wait(600)
        check(1); until("A master receipt for the whole order"); assertFalse("the master came before the answer", "Payment 1: Cash" in paper.words())
        tap("No"); until("Payment complete"); printed("Payment 1: Cash"); printed("Payment 2: Cash"); shot("master"); tap("Done", part = true); wait(800)
        seat(); tap("Denim jacket, M"); wait(500); shot("second-order")
        tap("Pay"); pay(); until("Print a receipt for this payment?"); tap("No"); until("Payment complete"); tap("Done", part = true); wait(600); quiet()
        tap("Receipts", first = true); wait(700); shot("receipts")
        tap("2 bills"); wait(500); shot("opened")
        until("Bill 1 of 2"); until("Bill 2 of 2"); assertTrue(all().toString(), all().any { it.startsWith("1st order at this table") } && all().any { it.startsWith("2nd order at this table") } && "Rs 3,540.00" in all())
        tap("2 bills"); wait(500); assertFalse("still open", "Bill 1 of 2" in all())
    } }
    // A table's bill shared equally: asked once, at the end; yes gives each guest a copy, and the one with both payments
    @Test fun sharedBill() { val paper = Paper(); Hand.at(Walk.till("shared", true, paper), "shared-bill", 1280, 760) {
        openTheDay(); tap("Tables"); wait(500); tap("1"); tap("2", first = false); wait(500); tap("Cotton scarf, Red"); tap("Pay"); wait(600)
        tap("Equally"); wait(400); shot("equally")
        tap("Exact"); tap("Charge", part = true); wait(800); assertFalse("asked before the last share", has("Print a receipt")); shot("second")
        tap("Exact"); tap("Charge", part = true); until("Print a receipt for each payment?"); shot("asked")
        val number = "DM-T1-000001"; assertFalse("printed before the answer", number in paper.words())
        tap("Yes, print"); until("Payment complete")
        fun copies() = paper.words().split("RECEIPT").size - 1
        repeat(60) { if (copies() < 3) wait(120) }; assertTrue("${copies()} papers: ${paper.words()}", copies() == 3)
    } }
    // With no receipt printer the question still comes, and says that nothing will print
    @Test fun noPrinter() = Hand.at(Demo.till("no-printer", true), "no-printer", 1280, 760) {
        openTheDay(); tap("Tables"); wait(500); tap("1"); tap("2", first = false); wait(500); tap("Cotton scarf, Red"); tap("Pay"); wait(600)
        tap("Exact"); tap("Charge", part = true); until("Print a receipt for this payment?"); until("No receipt printer is set up on this till"); shot("asked")
        tap("No"); until("Payment complete"); shot("done")
    }
    @Test fun refund() { val paper = Paper(); Hand.at(Walk.till("refund", true, paper), "refund") {
        openTheDay(); tap("Quick sale"); tap("Cotton scarf, Red"); tap("Pay"); wait(600); tap("Exact"); tap("Charge", part = true); until("Payment complete"); shot("done"); tap("Next sale")
        tap("Receipts", first = true); wait(500); tap("Cancel order"); wait(500); tap("Rung up by mistake"); shot("cancel"); tap("Cancel, give back", part = true); wait(1200); shot("cancelled")
        assertTrue(paper.words(), "REFUND" in paper.words() && "DM-T1-R000002" in paper.words())
    } }
    @Test fun setUp() = Hand.at(Walk.till("setup", true, setup = true), "set-up") {
        shot("first"); tap("Finish setting up"); tap("Aisha"); keys("4821"); wait(1200); shot("next")
        until("is ready to sell")
        // each line of the list opens its own page, and Esc comes back to it
        for (i in 0..4) {
            val at = changes().getOrNull(i) ?: lost("line ${i + 1} is not in the list")
            click(at.x, at.y); wait(700); shot("page${i + 1}"); assertTrue("line ${i + 1} opened nothing", !has("is ready to sell")); back(); until("is ready to sell")
        }
    }
    @Test fun kitchenScreen() { val c = Demo.till("kitchen") { it.get<com.restopos.core.sync.SessionStore>().setKitchen("482913") }; Hand.at(c, "kitchen-screen") { wait(800); shot("kitchen") } }
    @Test fun customerDisplay() { val c = Demo.till("display") { it.get<com.restopos.core.sync.SessionStore>().setDisplay("482913") }; Hand.at(c, "display-screen") { wait(800); shot("display") } }
}
