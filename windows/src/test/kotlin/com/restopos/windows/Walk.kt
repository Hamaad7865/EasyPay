package com.restopos.windows

import android.content.Context
import com.restopos.core.database.PrinterEntity
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import org.junit.Assert.assertFalse
import java.net.ServerSocket
import kotlin.concurrent.thread

// A receipt printer of the network kind: what is sent to it is kept, to be read.
class Paper {
    private val door = ServerSocket(0)
    val port = door.localPort
    private val got = StringBuffer()
    init {
        thread(isDaemon = true) {
            while (true) { val s = runCatching { door.accept() }.getOrNull() ?: break; runCatching { got.append(String(s.getInputStream().readBytes(), Charsets.ISO_8859_1)) } }
        }
    }
    fun words() = got.toString()
}

// The made-up shop or restaurant on a till with that printer, and the ways about it that every walk shares.
object Walk {
    fun till(name: String, restaurant: Boolean, paper: Paper = Paper(), light: Boolean = false, setup: Boolean = false): Context = Demo.till(name, restaurant, setup = setup, deposits = !restaurant, accounts = !restaurant) { parts ->
        val s = parts.get<SessionStore>()
        s.setLightMode(light)
        parts.get<TillDatabase>().ops().upsertPrinters(listOf(PrinterEntity(
            id = "d0000000-0000-4000-8000-0000000000c2", tenant_id = s.tenantId()!!, store_id = s.storeId()!!, name = "Receipts", kind = "network", address = "127.0.0.1:${paper.port}", is_receipt = true,
        )))
    }

    fun Hand.openTheDay() {
        tap("Clock in/out"); tap("Aisha"); keys("4821"); until("is clocked in")
        tap("Open the day"); keys("1500"); shot("drawer"); tap("Open the day"); until("Receipts"); wait()
    }
    fun Hand.menu(key: String) { click(45f, 39f); wait(); seek(key, 150f, 600f)
        val at = placeOf(key) { it.x < 340f } ?: lost("no $key in the menu"); click(at.x, at.y); wait(500) }

    private val PAGES = listOf(
        "This till", "Notifications", "Cash drawer", "Reports", "Payments", "Taxes", "Discounts", "Staff", "Roles", "Receipt",
        "Deposits", "Accounts", "Loyalty", "Printers", "Label printer", "Scanners", "Display", "Support", "Help",
    )
    // every page of Settings, each photographed; what is not in this program is not in its list
    fun Hand.settings(): List<String> {
        val seen = ArrayList<String>()
        repeat(2) {
            PAGES.filter { it !in seen }.forEach { p ->
                val at = placeOf(p) { it.x < 300f && it.y in 60f..690f } ?: return@forEach
                click(at.x, at.y); wait(500); shot("settings-" + p.lowercase().replace(' ', '-')); seen += p
                assertFalse("the MRA is in $p", all().any { it == "MRA" })
            }
            wheel(150f, 500f, 20f)
        }
        return seen
    }
}
