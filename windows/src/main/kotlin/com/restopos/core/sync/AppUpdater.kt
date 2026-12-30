package com.restopos.core.sync

import android.content.Context
import android.content.Intent
import android.net.Uri
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.security.DigestInputStream
import java.security.MessageDigest
import javax.inject.Inject
import javax.inject.Singleton
import kotlin.concurrent.thread

// Where a download of the till's own update has got to.
sealed interface Download {
    data object None : Download
    data object Running : Download
    data class Ready(val apk: Uri) : Download
    data object Failed : Download
}

// Fetches the till's own update, an installer for Windows, and hands it over to
// be installed (Program.install). The address says what the file must add up to
// ("#sha256=..."): what came down otherwise is thrown away, never opened.
@Singleton
class AppUpdater @Inject constructor(@ApplicationContext private val context: Context) {
    @Volatile private var at: Download = Download.None
    private var version: Int? = null

    fun start(versionCode: Int, url: String): Boolean {
        if (version == versionCode && at != Download.Failed && at != Download.None) return true
        val sum = url.substringAfter("#sha256=", "")
        if (!Regex("[0-9a-fA-F]{64}").matches(sum)) return false
        val file = File(folder(context), "EasyPay-Till-$versionCode.msi")
        version = versionCode
        at = Download.Running
        thread(isDaemon = true, name = "update") {
            at = runCatching {
                file.parentFile.deleteRecursively(); file.parentFile.mkdirs()
                val part = File(file.path + ".part")
                val c = URI(url.substringBefore('#')).toURL().openConnection() as HttpURLConnection
                c.connectTimeout = 15_000; c.readTimeout = 30_000
                check(c.responseCode == 200)
                val seen = MessageDigest.getInstance("SHA-256")
                DigestInputStream(c.inputStream, seen).use { from -> part.outputStream().use { from.copyTo(it) } }
                check(seen.digest().joinToString("") { "%02x".format(it) }.equals(sum, true)) { "not the file that was released" }
                check(part.renameTo(file))
                Download.Ready(Uri.fromFile(file)) as Download
            }.getOrElse { file.parentFile.deleteRecursively(); Download.Failed }
        }
        return true
    }

    fun poll(): Download = at
    fun canInstall(): Boolean = true
    fun allowIntent(): Intent = Intent("allow")
    fun installIntent(apk: Uri): Intent = Intent(Intent.ACTION_INSTALL, apk)

    companion object { fun folder(context: Context) = File(context.cacheDir, "update") }
}
