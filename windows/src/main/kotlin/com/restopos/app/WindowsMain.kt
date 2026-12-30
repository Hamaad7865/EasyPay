package com.restopos.app

import android.content.Context
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.painter.BitmapPainter
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.WindowPlacement
import androidx.compose.ui.window.WindowPosition
import androidx.compose.ui.window.application
import androidx.compose.ui.window.rememberWindowState
import com.restopos.core.data.AutoClose
import com.restopos.core.data.Backup
import com.restopos.core.data.DueReminders
import com.restopos.core.data.Journey
import com.restopos.core.print.Printing
import com.restopos.core.sync.SessionStore
import com.restopos.core.sync.SyncScheduler
import com.restopos.feature.display.CableDisplay
import com.restopos.windows.AtTheTill
import com.restopos.windows.Injector
import com.restopos.windows.Keys
import com.restopos.windows.NewVersion
import com.restopos.windows.Pick
import com.restopos.windows.Program
import com.restopos.windows.Till
import com.restopos.windows.TillParts
import com.restopos.windows.WindowsPrinters
import com.sun.jna.platform.win32.Kernel32
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.awt.AWTEvent
import java.awt.Dimension
import java.awt.Toolkit
import java.awt.event.MouseEvent
import java.awt.event.WindowAdapter
import java.awt.event.WindowEvent

// The till on Windows: the Android till's own screens and rules (taken from
// ../android when this is built), in a window. See windows/README.md.
fun main() {
    if (!Program.only()) return
    val context = Context(Program.home)
    begin(context)
    // -Deasypay.check=true: an installed program looked over by a script. It opens beside the screen, says
    // in its folder that its first screen was drawn, and closes.
    // "update": it first takes the update its server names, as if Install were pressed.
    val check = System.getProperty("easypay.check") in listOf("true", "update")
    application {
        val state = if (check) rememberWindowState(position = WindowPosition((-4000).dp, (-4000).dp), size = DpSize(1280.dp, 760.dp))
            else rememberWindowState(placement = WindowPlacement.Maximized, size = DpSize(1280.dp, 760.dp))
        var before by remember { mutableStateOf(WindowPlacement.Maximized) }
        fun full() {
            if (state.placement == WindowPlacement.Fullscreen) state.placement = before
            else { before = state.placement; state.placement = WindowPlacement.Fullscreen }
        }
        Window(
            onCloseRequest = ::exitApplication, state = state, title = "EasyPay Till", focusable = !check,
            icon = remember { BitmapPainter(org.jetbrains.skia.Image.makeFromEncoded(R::class.java.classLoader.getResourceAsStream("easypay-icon.png")!!.readBytes()).toComposeImageBitmap()) },
            // what nothing on the screen took
            onKeyEvent = { e -> Keys.left(e) { full() } },
        ) {
            DisposableEffect(Unit) {
                window.minimumSize = Dimension(656, 480)
                Pick.over = window
                val front = object : WindowAdapter() { override fun windowActivated(e: WindowEvent) = AtTheTill.used(context) }
                window.addWindowListener(front)
                Toolkit.getDefaultToolkit().addAWTEventListener({ e ->
                    if (e.id == MouseEvent.MOUSE_PRESSED) {
                        AtTheTill.used(context)
                        // the mouse's own back key
                        if ((e as MouseEvent).button == 4) Keys.back()
                    }
                }, AWTEvent.MOUSE_EVENT_MASK)
                onDispose { window.removeWindowListener(front) }
            }
            // opened a second time from its icon: this one comes to the front
            LaunchedEffect(Unit) { while (true) { delay(1000); if (Program.askedToShow()) { state.isMinimized = false; window.toFront(); window.requestFocus() } } }
            // A till that goes dark between orders is a nuisance; Settings, Display can let it.
            val awake by remember { Injector.main.get<SessionStore>() }.keepAwake.collectAsState(initial = true)
            LaunchedEffect(awake) { while (awake) { runCatching { Kernel32.INSTANCE.SetThreadExecutionState(1 or 2) }; delay(30_000) } }
            if (check) LaunchedEffect(Unit) { delay(6000); if (System.getProperty("easypay.check") == "update") NewVersion.take(context); java.io.File(Program.home, "check.txt").writeText("${BuildConfig.VERSION_NAME} ${window.width}x${window.height}"); exitApplication() }
            Till(context)
        }
        CableDisplay()
    }
}

// What the Android till does as it starts (RestoPosApp and MainActivity), in the same order.
fun begin(context: Context) {
    // A backup picked at the first screen is moved into place before anything has opened the database.
    Backup.applyWaiting(context)
    com.restopos.core.common.Crashes.install(context)
    NewVersion.opened(context)
    WindowsPrinters.keepIn(context.filesDir)
    Injector.main = TillParts.of(context)
    val printing = Injector.main.get<Printing>()
    printing.scope.launch { runCatching { Journey.alone = printing.settings().alone } }
    Injector.main.get<DueReminders>().start()
    Injector.main.get<AutoClose>().start()
    Keys.used = { AtTheTill.used(context) }
    Keys.install()
    SyncScheduler.pullNow(context)
}
