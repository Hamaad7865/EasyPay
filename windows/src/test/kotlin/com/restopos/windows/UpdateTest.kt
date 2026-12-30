package com.restopos.windows

import com.restopos.app.BuildConfig
import com.restopos.core.network.ApiClient
import com.restopos.core.sync.AppUpdater
import com.restopos.core.sync.Download
import com.restopos.windows.Walk.openTheDay
import com.sun.net.httpserver.HttpServer
import com.sun.net.httpserver.HttpsConfigurator
import com.sun.net.httpserver.HttpsServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory

// A server that names a newer till for Windows, and the place its installer is fetched from (https, as the till asks).
class UpdateServer(sum: String? = null) {
    val file = ByteArray(300_000) { (it * 7).toByte() }
    val sha = sum ?: MessageDigest.getInstance("SHA-256").digest(file).joinToString("") { "%02x".format(it) }
    @Volatile var version = BuildConfig.VERSION_CODE + 1
    private val downloads = HttpsServer.create(InetSocketAddress("localhost", 0), 0).apply {
        httpsConfigurator = HttpsConfigurator(ssl())
        createContext("/till.msi") { e -> e.sendResponseHeaders(200, file.size.toLong()); e.responseBody.use { it.write(file) } }
        start()
    }
    val url = "https://localhost:${downloads.address.port}/till.msi"
    private val api = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/health") { e ->
            // a tablet's own file is always named beside it, and is never this till's
            val text = """{"ok":true,"till":{"version":999,"name":"9.9.9","url":"https://localhost/easypay.apk"},"windows":""" +
                (if (version == 0) "null" else """{"version":$version,"name":"0.9.99","url":"$url","sha256":"$sha"}""") + "}"
            e.responseHeaders.add("Content-Type", "application/json"); e.sendResponseHeaders(200, text.length.toLong()); e.responseBody.use { it.write(text.toByteArray()) }
        }
        createContext("/") { e -> e.sendResponseHeaders(503, -1); e.close() }
        start()
    }
    val address = "http://127.0.0.1:${api.address.port}"

    private fun ssl(): SSLContext {
        val store = File.createTempFile("localhost", ".p12").apply { delete(); deleteOnExit() }
        ProcessBuilder(File(System.getProperty("java.home"), "bin/keytool.exe").path, "-genkeypair", "-alias", "a", "-keyalg", "RSA", "-dname", "CN=localhost", "-ext", "san=dns:localhost",
            "-storetype", "PKCS12", "-keystore", store.path, "-storepass", "secret").redirectErrorStream(true).start().waitFor(60, TimeUnit.SECONDS)
        val keys = KeyStore.getInstance("PKCS12").apply { store.inputStream().use { load(it, "secret".toCharArray()) } }
        val mine = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(keys, "secret".toCharArray()) }
        val trusted = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(keys) }
        return SSLContext.getInstance("TLS").apply { init(mine.keyManagers, trusted.trustManagers, null); HttpsURLConnection.setDefaultSSLSocketFactory(socketFactory) }
    }
}

class UpdateTest {
    private fun ends(updater: AppUpdater): Download { for (i in 1..100) { if (updater.poll() != Download.Running) break; Thread.sleep(100) }; return updater.poll() }

    @Test fun offeredFetchedAndReady() {
        val server = UpdateServer()
        val till = Demo.till("update", false, server = server.address)
        NewVersion.again()
        Hand.at(till, "update") {
            openTheDay(); until("A new version of the till is available: EasyPay 0.9.99."); shot("offered")
            // not over a sale that is being rung up, nor while it is paid
            tap("Ceramic mug, Blue"); gone("A new version of the till"); tap("Pay"); wait(600); gone("A new version of the till"); back(); wait(500)
            menu0(); until("A new version of the till"); tap("Update"); until("EasyPay 0.9.99 is available"); shot("sheet")
            tap("Download"); until("EasyPay 0.9.99 is ready to install"); shot("fetched")
            maybe("Later"); wait(400); shot("strip")
        }
        assertEquals(server.file.size.toLong(), File(AppUpdater.folder(till), "EasyPay-Till-${server.version}.msi").length())
    }
    private fun Hand.menu0() { tap("Receipts", first = true); wait(500) }

    @Test fun laterIsLater() {
        val till = Demo.till("update-later", false, server = UpdateServer().address)
        NewVersion.again()
        Hand.at(till, "update-later") { openTheDay(); until("A new version of the till"); tap("Later"); gone("A new version of the till"); shot("quiet") }
        assertTrue(NewVersion.quiet()); NewVersion.again(); assertFalse(NewVersion.quiet())
    }

    @Test fun whatWentWrongIsSaid() {
        val till = Demo.till("update-failed", false, server = UpdateServer().address)
        File(Program.home, "update.txt").writeText("1603\r\n")
        NewVersion.again(); NewVersion.opened(till)
        assertNull("said once", Program.updated())
        Hand.at(till, "update-failed") { openTheDay(); until("could not be installed (Windows says 1603)"); shot("failed") }
        NewVersion.again()
    }

    @Test fun onlyTheWindowsTillAndOnlyTheRightFile() = runBlocking {
        val none = UpdateServer().apply { version = 0 }
        Demo.till("update-none", server = none.address)
        assertNull(Injector.main.get<ApiClient>().latestTill()) // the tablets' APK is named there, and is not this till's
        val wrong = UpdateServer(sum = "0".repeat(64))
        val till = Demo.till("update-wrong", server = wrong.address)
        val r = Injector.main.get<ApiClient>().latestTill()!!
        val updater = Injector.main.get<AppUpdater>()
        assertTrue(updater.start(r.version, r.url)); assertEquals(Download.Failed, ends(updater))
        assertFalse(AppUpdater.folder(till).exists())
        assertFalse("no sum, no download", updater.start(r.version, r.url.substringBefore('#')))
    }
}
