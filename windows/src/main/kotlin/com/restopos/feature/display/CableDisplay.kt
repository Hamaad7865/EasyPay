package com.restopos.feature.display

import android.hardware.display.DisplayManager
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Window
import androidx.compose.ui.window.WindowPosition
import androidx.compose.ui.window.WindowState
import com.restopos.core.display.DisplayFeed
import com.restopos.core.display.DisplayPictures
import com.restopos.core.sync.SessionStore
import com.restopos.windows.Injector

// The customer display on a second monitor of this computer: a window of its
// own that fills that monitor, drawn by the same CustomerScreen as a tablet
// set up as a customer display and fed straight from this till's DisplayFeed.
// Switched on in Settings, Printers, and kept on this computer.
@Composable
fun CableDisplay() {
    val session = remember { Injector.main.get<SessionStore>() }
    val till by produceState(false) { value = !session.isKitchen() && !session.isDisplay() }
    val on by session.cableDisplay.collectAsState(false)
    if (!till || !on) return
    val manager = remember { DisplayManager() }
    var screen by remember { mutableStateOf(manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).firstOrNull()) }
    DisposableEffect(Unit) {
        val listener = object : DisplayManager.DisplayListener {
            private fun look() { screen = manager.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION).firstOrNull() }
            override fun onDisplayAdded(displayId: Int) = look()
            override fun onDisplayRemoved(displayId: Int) = look()
            override fun onDisplayChanged(displayId: Int) = look()
        }
        manager.registerDisplayListener(listener, null)
        onDispose { manager.unregisterDisplayListener(listener) }
    }
    val d = screen ?: return
    val at = d.device.defaultConfiguration.bounds
    androidx.compose.runtime.key(d.name) {
        Window(
            onCloseRequest = {}, title = "EasyPay customer display", undecorated = true, resizable = false, focusable = false, alwaysOnTop = true,
            state = remember { WindowState(position = WindowPosition(at.x.dp, at.y.dp), size = DpSize(at.width.dp, at.height.dp)) },
        ) { Box { CablePicture() } }
    }
}

// what that window shows
@Composable
fun CablePicture() {
    val session = remember { Injector.main.get<SessionStore>() }
    val feed = remember { Injector.main.get<DisplayFeed>() }
    val posters = remember { Injector.main.get<DisplayPictures>() }
    val live = remember { feed.live() }
    val picture by live.collectAsState(null)
    val message by session.cableMessage.collectAsState("")
    val logoData by feed.logo.collectAsState(null)
    val logo = remember(logoData) { decodePicture(logoData) }
    val rowsFlow = remember { posters.of(DisplayPictures.CABLE) }
    val rows by rowsFlow.collectAsState(emptyList())
    val pictures = remember(rows.map { it.hash }) {
        rows.mapNotNull { r -> runCatching { android.graphics.BitmapFactory.decodeByteArray(r.jpeg, 0, r.jpeg.size)?.asImageBitmap() }.getOrNull() }
    }
    androidx.compose.material3.ProvideTextStyle(com.restopos.windows.TextStyle()) {
        picture?.let { CustomerScreen(it.copy(message = message), logo, pictures) }
    }
}
