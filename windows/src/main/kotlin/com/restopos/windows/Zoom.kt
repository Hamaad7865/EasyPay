package com.restopos.windows

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.restopos.core.ui.T
import com.restopos.core.ui.V
import com.restopos.core.ui.VBtn
import java.awt.event.KeyEvent
import java.io.File

// How large this computer's own user wants the till drawn: a share of the usual size (fit, in TillScreen.kt).
// Kept on this computer, beside the till's data.
object Zoom {
    val steps = listOf(70, 80, 90, 100, 110, 125, 150)
    private val file get() = File(Program.home, "size.txt")
    var percent by mutableIntStateOf(runCatching { file.readText().trim().toInt() }.getOrNull()?.takeIf { it in steps } ?: 100)
        private set

    fun set(to: Int) { percent = to; runCatching { file.writeText(to.toString()) } }
    fun larger() = steps.firstOrNull { it > percent }?.let { set(it) }
    fun smaller() = steps.lastOrNull { it < percent }?.let { set(it) }

    // Ctrl and +, - or 0, as in a browser. True: it was one of them, and no screen has it.
    fun key(e: KeyEvent): Boolean {
        if (!e.isControlDown || e.isAltDown || e.isAltGraphDown || e.isMetaDown) return false
        if (e.id == KeyEvent.KEY_TYPED) return e.keyChar in "+=-0"
        val go: () -> Unit = when (e.keyCode) {
            KeyEvent.VK_PLUS, KeyEvent.VK_ADD, KeyEvent.VK_EQUALS -> ::larger
            KeyEvent.VK_MINUS, KeyEvent.VK_SUBTRACT -> ::smaller
            KeyEvent.VK_0, KeyEvent.VK_NUMPAD0 -> { { set(100) } }
            else -> return false
        }
        if (e.id == KeyEvent.KEY_PRESSED) go()
        return true
    }
}

// Settings, Display.
@Composable
fun SizePanel() {
    val card = RoundedCornerShape(16.dp)
    Row(
        Modifier.fillMaxWidth().clip(card).background(V.Panel).border(1.dp, V.Stroke, card).padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(Modifier.weight(1f).padding(end = 14.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            T("Size on the screen", 15.sp, 700)
            T("How large everything is drawn. On the keyboard: Ctrl and + or -, and Ctrl and 0 for the usual size.", 13.sp, 500, V.Text2, lines = 3, height = 18.sp)
        }
        VBtn("−", Modifier.width(52.dp), V.Key2, V.Text, 46.dp, size = 20.sp, weight = 700) { Zoom.smaller() }
        Box(Modifier.width(64.dp), contentAlignment = Alignment.Center) { T("${Zoom.percent}%", 16.sp, 800) }
        VBtn("+", Modifier.width(52.dp), V.Key2, V.Text, 46.dp, size = 20.sp, weight = 700) { Zoom.larger() }
    }
}
