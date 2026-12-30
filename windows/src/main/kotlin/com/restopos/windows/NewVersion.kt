package com.restopos.windows

import android.content.Context
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.app.BuildConfig
import com.restopos.core.common.AppUpdate
import com.restopos.core.common.TillRelease
import com.restopos.core.network.ApiClient
import com.restopos.core.sync.AppUpdater
import com.restopos.core.sync.Download
import com.restopos.core.ui.T
import com.restopos.core.ui.Toaster
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import kotlinx.coroutines.delay
import kotlin.concurrent.thread

// A newer EasyPay on Windows. The till asks its server as it opens and every hour it is open (the edits
// update-*.edit); what it finds is said in a strip under the top bar. Nothing is fetched or installed until
// somebody says so: the sheet is the Android till's own, the installing is Program.install.
object NewVersion {
    const val EVERY = 60 * 60_000L
    private const val LATER = 12 * 60 * 60_000L

    private var quietUntil by mutableLongStateOf(0L)
    internal var failed by mutableStateOf<Int?>(null) // what Windows Installer answered to a try that did not work

    fun later() { quietUntil = System.currentTimeMillis() + LATER }
    fun again() { quietUntil = 0; failed = null }
    fun quiet() = System.currentTimeMillis() < quietUntil

    // As the till starts: was it closed for an update, and how did that go?
    fun opened(context: Context) {
        val code = Program.updated() ?: return
        // the script that opened this till may still be on its last line there
        thread(isDaemon = true) { repeat(5) { Thread.sleep(3000); if (AppUpdater.folder(context).deleteRecursively()) return@thread } }
        if (code == 0) Toaster.say("This till was updated to EasyPay ${BuildConfig.VERSION_NAME}.") else failed = code
    }

    // The whole of it with nobody there, for a script that tries an update (-Deasypay.check=update).
    suspend fun take(context: Context) {
        val r = AppUpdate.newer(BuildConfig.VERSION_CODE, Injector.main.get<ApiClient>().latestTill()) ?: return
        val updater = Injector.main.get<AppUpdater>()
        if (failed != null || !updater.start(r.version, r.url)) return
        while (updater.poll() == Download.Running) delay(200)
        (updater.poll() as? Download.Ready)?.let { context.startActivity(updater.installIntent(it.apk)) }
    }
}

@Composable
fun UpdateStrip(release: TillRelease?, ready: Boolean, onOpen: () -> Unit) {
    if (release == null || NewVersion.quiet()) return
    val failed = NewVersion.failed
    Row(
        Modifier.fillMaxWidth().background(V.BlueWash).padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        T(
            when {
                ready -> "EasyPay ${release.name} is ready to install."
                failed == 1602 -> "The update to EasyPay ${release.name} was cancelled. This till is as it was."
                failed != null -> "EasyPay ${release.name} could not be installed (Windows says $failed). This till is as it was."
                else -> "A new version of the till is available: EasyPay ${release.name}."
            },
            14.sp, 700, V.BlueSoft, Modifier.weight(1f), lines = 2,
        )
        VBtn("Later", height = 38.dp, radius = 10.dp, size = 14.sp) { NewVersion.later() }
        VBtn(if (ready) "Install" else if (failed != null) "Try again" else "Update", bg = V.Blue, fg = Color.White, height = 38.dp, radius = 10.dp, size = 14.sp, onClick = onOpen)
    }
}
