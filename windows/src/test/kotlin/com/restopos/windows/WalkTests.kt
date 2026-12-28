package com.restopos.windows

// The till walked through as its people use it, with no screen: a sale, an
// exchange, a table and its kitchen, the day closed, every page, the light
// look, several window sizes. Photographs are in build/shots.

import com.restopos.windows.Walk.menu
import com.restopos.windows.Walk.openTheDay
import com.restopos.windows.Walk.settings
import org.junit.Assert.assertEquals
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
class RestaurantOrderTest {
    @Test fun order() { val paper = Paper(); Hand.at(Walk.till("rest", true, paper), "restaurant") {
        openTheDay(); tap("2"); tap("3"); wait(500); shot("order")
        tap("Home"); tap("Ceramic mug, Blue"); wait(400); shot("item"); tap("Food"); tap("Rum raisin chocolate"); shot("lines")
        tap("Send to kitchen", part = true); wait(800); shot("sent")
        tap("Kitchen"); wait(); shot("kitchen")
        tap("Tables"); tap("2"); shot("table")
        tap("Pay", part = false); wait(600); shot("pay"); keys("1000"); tap("Charge", part = true); wait(1200); shot("done")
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
        listOf("Quick sale", "Takeaway", "Kitchen", "Bookings", "Orders", "Receipts").forEach { tap(it, first = true); wait(400); shot(it) }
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
class CustomerScreenTest {
    @Test fun cable() {
        val c = Walk.till("cable", false)
        Hand.at(c, "cable-till") { openTheDay(); tap("Ceramic mug, Blue"); Hand.at(c, "cable", 1280, 800, { com.restopos.feature.display.CablePicture() }) { until("Ceramic mug, Blue"); until("Rs 320.00"); shot("customer") } }
    }
}
