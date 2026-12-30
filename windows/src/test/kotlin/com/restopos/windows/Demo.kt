package com.restopos.windows

import android.content.Context
import com.restopos.app.BuildConfig
import com.restopos.core.data.Journey
import com.restopos.core.database.TillDatabase
import com.restopos.core.network.ApiClient
import com.restopos.core.network.AuthClient
import com.restopos.core.network.MailClient
import com.restopos.core.sync.SessionStore
import kotlinx.coroutines.runBlocking
import java.io.File

// A till of its own for a test: a new folder, the made-up shop or restaurant in it, and no server at all.
object Demo {
    const val NOWHERE = "http://127.0.0.1:9"
    fun till(name: String, restaurant: Boolean? = null, plan: String? = null, deposits: Boolean = false, accounts: Boolean = false, setup: Boolean = false, server: String = NOWHERE, more: suspend (Injector) -> Unit = {}): Context {
        val home = File(System.getProperty("easypay.data") ?: "build/test-data", name + "-" + System.nanoTime()).apply { mkdirs(); deleteOnExit() }
        val context = Context(home)
        WindowsPrinters.keepIn(context.filesDir)
        val parts = TillParts.of(context).apply {
            tell(AuthClient::class.java) { AuthClient(context, server) }
            tell(ApiClient::class.java) { ApiClient(server, get<AuthClient>(), BuildConfig.VERSION_CODE) }
            tell(MailClient::class.java) { MailClient(NOWHERE) }
        }
        Injector.main = parts
        if (restaurant != null) runBlocking {
            DemoShop.seed(context, parts.get<TillDatabase>(), parts.get<SessionStore>(), restaurant, plan, setup, null, deposits, accounts)
            Journey.alone = parts.get<com.restopos.core.print.Printing>().settings().alone
        }
        runBlocking { more(parts) }
        // as begin() does
        parts.get<com.restopos.core.data.DueReminders>().start()
        parts.get<com.restopos.core.data.AutoClose>().start()
        return context
    }
}
