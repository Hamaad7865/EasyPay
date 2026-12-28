package com.restopos.core.sync

import android.content.Context
import android.content.Intent
import android.net.Uri
import dagger.hilt.android.qualifiers.ApplicationContext
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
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

// Fetches the till's own update (an installer for Windows; ApiClient offers no
// other kind) and opens it. The installer replaces the program, so the till
// closes itself once the installer has started.
@Singleton
class AppUpdater @Inject constructor(@ApplicationContext private val context: Context) {
    @Volatile private var at: Download = Download.None
    private var version: Int? = null

    fun start(versionCode: Int, url: String): Boolean {
        if (version == versionCode && at != Download.Failed && at != Download.None) return true
        val ending = if (url.substringBefore('?').endsWith(".msi", true)) "msi" else "exe"
        val file = File(context.cacheDir, "update/EasyPay-Till-$versionCode.$ending")
        version = versionCode
        at = Download.Running
        thread(isDaemon = true, name = "update") {
            at = runCatching {
                file.parentFile.deleteRecursively(); file.parentFile.mkdirs()
                val part = File(file.path + ".part")
                val c = URI(url).toURL().openConnection() as HttpURLConnection
                c.connectTimeout = 15_000; c.readTimeout = 30_000
                check(c.responseCode == 200)
                val size = c.contentLengthLong
                c.inputStream.use { from -> part.outputStream().use { from.copyTo(it) } }
                // a line that dropped leaves a file that is short, not an error
                check(size < 0 || part.length() == size)
                check(part.renameTo(file))
                Download.Ready(Uri.fromFile(file)) as Download
            }.getOrDefault(Download.Failed)
        }
        return true
    }

    fun poll(): Download = at
    fun canInstall(): Boolean = true
    fun allowIntent(): Intent = Intent("allow")
    fun installIntent(apk: Uri): Intent = Intent(Intent.ACTION_INSTALL, apk)
}
