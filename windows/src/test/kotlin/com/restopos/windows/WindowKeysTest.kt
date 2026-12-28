package com.restopos.windows

import androidx.compose.ui.awt.ComposeWindow
import org.junit.Assert.assertEquals
import org.junit.Test
import java.awt.Component
import java.awt.Container
import java.awt.event.KeyEvent
import javax.swing.SwingUtilities

// The number keys of the keyboard, through a real window of the kind the till
// opens: it stands outside the screen and never takes the keyboard from anyone.
class WindowKeysTest {
    @Test fun aKeyNothingTookReachesThePad() {
        val got = StringBuffer(); var full = 0
        lateinit var w: ComposeWindow
        SwingUtilities.invokeAndWait {
            w = ComposeWindow().apply {
                focusableWindowState = false; isUndecorated = true; setBounds(-4000, -4000, 200, 200)
                setContent(onKeyEvent = { Keys.left(it) { full++ } }) { TypedKeys({ got.append("!") }) { got.append(it) } }
                isVisible = true
            }
        }
        try {
            Thread.sleep(800)
            fun inside(c: Component): List<Component> = listOf(c) + ((c as? Container)?.components?.flatMap { inside(it) } ?: emptyList())
            SwingUtilities.invokeAndWait {
                val on = inside(w).last { it.keyListeners.isNotEmpty() }
                fun send(id: Int, code: Int, c: Char) = on.keyListeners.forEach { l -> KeyEvent(on, id, System.currentTimeMillis(), 0, code, c).let { if (id == KeyEvent.KEY_TYPED) l.keyTyped(it) else l.keyPressed(it) } }
                send(KeyEvent.KEY_TYPED, 0, '7'); send(KeyEvent.KEY_TYPED, 0, ',')
                send(KeyEvent.KEY_PRESSED, KeyEvent.VK_BACK_SPACE, '\b'); send(KeyEvent.KEY_PRESSED, KeyEvent.VK_ENTER, '\n'); send(KeyEvent.KEY_PRESSED, KeyEvent.VK_F11, KeyEvent.CHAR_UNDEFINED)
            }
            assertEquals("7.back!", got.toString()); assertEquals(1, full)

            // a person's keys, all the way: held back a moment in case a scanner is typing, then handed on
            got.setLength(0)
            lateinit var on: Component
            SwingUtilities.invokeAndWait { on = inside(w).last { it.keyListeners.isNotEmpty() } }
            fun send(id: Int, code: Int, c: Char) = SwingUtilities.invokeAndWait {
                val e = KeyEvent(on, id, System.currentTimeMillis(), 0, code, c)
                if (!Keys.take(e)) java.awt.KeyboardFocusManager.getCurrentKeyboardFocusManager().redispatchEvent(on, e)
            }
            fun strike(c: Char, gap: Long, code: Int = c.code) { send(KeyEvent.KEY_PRESSED, code, c); send(KeyEvent.KEY_TYPED, 0, c); send(KeyEvent.KEY_RELEASED, code, c); Thread.sleep(gap) }
            fun got(): String { Thread.sleep(200); SwingUtilities.invokeAndWait {}; return got.toString().also { got.setLength(0) } }
            "4821".forEach { strike(it, 120) }; assertEquals("4821", got())
            strike('1', 10); strike('2', 120); strike('3', 0); assertEquals("123", got()) // two keys nearly together
            strike('5', 120); strike('\b', 120, KeyEvent.VK_BACK_SPACE); strike('6', 120); strike('\n', 120, KeyEvent.VK_ENTER); assertEquals("5back6!", got())
            strike('9', 5); strike('\n', 0, KeyEvent.VK_ENTER); assertEquals("9!", got()) // one key and Enter at once is no scan
            "200000".forEach { strike(it, 3) }; strike('\n', 0, KeyEvent.VK_ENTER); assertEquals("a scan was typed on the pad", "", got())
        } finally { SwingUtilities.invokeAndWait { w.dispose() } }
    }
}
