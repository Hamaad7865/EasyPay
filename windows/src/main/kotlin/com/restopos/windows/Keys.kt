package com.restopos.windows

import android.view.InputDevice
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.awt.awtEventOrNull
import com.restopos.core.common.Scanner
import java.awt.KeyboardFocusManager
import java.awt.event.KeyEvent
import javax.swing.Timer

// The computer's keyboard, and the scanners that type through it.
//
// A scanner's keys are told from a person's by their speed, as the Android
// till does. What differs: Windows does not say which device a key came from.
// So where a scanner was added (Settings, Scanners), the keys are held back
// for a moment while a screen takes scans: keys that come as fast as only a
// scanner types are kept from the screen and put together into the code, and
// keys a person typed go on to it. HOLD is too short for a person to notice.
object Keys {
    private const val HOLD = 45

    // ---- back ----
    class Back(val go: () -> Unit) { var on = true }
    val backs = ArrayList<Back>()
    fun back(): Boolean { backs.lastOrNull { it.on }?.go?.invoke() ?: return false; return true }

    // ---- the number pads drawn on the screen, typed on with the real keys ----
    // the pad on top has them; "0".."9", ".", "back"
    val pads = ArrayList<Pad>()
    class Pad(val enter: () -> Boolean, val press: (String) -> Unit)

    // A key nothing on the screen took (the window asks last). Compose's fields take what is typed in them before this.
    fun left(e: KeyEvent): Boolean {
        val pad = pads.lastOrNull()
        if (e.id == KeyEvent.KEY_PRESSED) {
            if (e.keyCode == KeyEvent.VK_ESCAPE) return back()
            if (e.keyCode == KeyEvent.VK_BACK_SPACE && pad != null) { pad.press("back"); return true }
            if (e.keyCode == KeyEvent.VK_ENTER && pad != null) return pad.enter()
        }
        if (e.id == KeyEvent.KEY_TYPED && pad != null) {
            val c = if (e.keyChar == ',') '.' else e.keyChar
            if (c in '0'..'9' || c == '.') { pad.press(c.toString()); return true }
        }
        return false
    }

    // the same, as the window hands it over
    fun left(e: androidx.compose.ui.input.key.KeyEvent, full: () -> Unit): Boolean {
        val key = e.awtEventOrNull ?: return false
        if (key.id == KeyEvent.KEY_PRESSED && key.keyCode == KeyEvent.VK_F11) { full(); return true }
        return left(key)
    }

    // ---- scans ----
    private val held = ArrayList<KeyEvent>()
    private var replaying = false
    private var swallow = false // the releases of a scan's own keys
    private val wait = Timer(HOLD) { replay() }.apply { isRepeats = false }

    var used: () -> Unit = {}

    fun install() = KeyboardFocusManager.getCurrentKeyboardFocusManager().addKeyEventDispatcher { take(it) }

    private fun ends(e: KeyEvent) = e.keyCode == KeyEvent.VK_ENTER || e.keyCode == KeyEvent.VK_TAB
    private fun code(e: KeyEvent) = if (e.keyChar == KeyEvent.CHAR_UNDEFINED) 0 else e.keyChar.code
    // a character, not Ctrl+V and its like
    private fun writes(e: KeyEvent) = !e.isControlDown && !e.isAltDown && !e.isMetaDown || e.isAltGraphDown

    // True: the key goes no further.
    fun take(e: KeyEvent): Boolean {
        if (replaying) return false
        if (e.id == KeyEvent.KEY_PRESSED) used()
        if (Zoom.key(e)) return true
        val typed = e.id == KeyEvent.KEY_TYPED && writes(e) && code(e) >= 32 && code(e) != 127
        val ending = e.id == KeyEvent.KEY_PRESSED && ends(e)

        // Settings, Scanners is listening: nothing of a scan reaches the screen
        val listener = Scanner.listener
        if (listener != null) {
            if (typed) { Scanner.listen(InputDevice.SCANNER, code(e), false, e.`when`); return true }
            if (ending) { Scanner.listen(InputDevice.SCANNER, 0, true, e.`when`)?.let { listener(InputDevice.SCANNER, it) }; return true }
            return ends(e) || (e.id == KeyEvent.KEY_TYPED && writes(e))
        }
        // scan mode: every key is the scanner's, as on the tablet
        if (Scanner.capturing) {
            if (typed) { Scanner.wedge.key(code(e), e.`when`); return true }
            if (ending) { Scanner.wedge.enter()?.let { Scanner.scanned(it) }; return true }
            if (e.id == KeyEvent.KEY_PRESSED && e.keyCode == KeyEvent.VK_BACK_SPACE) { Scanner.wedge.backspace(); return true }
            return ends(e) || (e.id == KeyEvent.KEY_TYPED && writes(e)) || e.keyCode == KeyEvent.VK_BACK_SPACE
        }
        // with a number pad on the screen too: a code scanned there is not an amount
        if (Scanner.takes(InputDevice.SCANNER) || pads.isNotEmpty()) return hold(e, typed, ending)
        // by speed alone: the code's own keys were typed where the focus is, its Enter is not pressed there
        if (typed) Scanner.key(code(e), false, e.`when`)
        if (ending && e.keyCode == KeyEvent.VK_ENTER) Scanner.key(0, true, e.`when`)?.let { Scanner.scanned(it); swallow = true; return true }
        if (swallow && e.keyCode == KeyEvent.VK_ENTER || swallow && e.id == KeyEvent.KEY_TYPED && e.keyChar == '\n') {
            if (e.id == KeyEvent.KEY_RELEASED) swallow = false
            return true
        }
        return false
    }

    private fun hold(e: KeyEvent, typed: Boolean, ending: Boolean): Boolean {
        if (swallow && ends(e)) { if (e.id == KeyEvent.KEY_RELEASED) swallow = false; return true }
        if (swallow && e.id == KeyEvent.KEY_TYPED && (e.keyChar == '\n' || e.keyChar == '\t')) return true
        if (ending) {
            val code = held.filter { it.id == KeyEvent.KEY_TYPED }.joinToString("") { it.keyChar.toString() }.trim()
            if (code.length >= 3) {
                wait.stop(); held.clear(); swallow = true
                Scanner.scanned(code)
                return true
            }
        }
        // only what writes is held, and what belongs to it (its press and release): the arrows and the rest go on at once
        val writing = typed || (writes(e) && e.keyCode != KeyEvent.VK_BACK_SPACE && code(e) >= 32 && code(e) != 127)
        if (!writing && held.isEmpty()) return false
        held += e
        wait.restart()
        return true
    }

    private fun replay() {
        val keys = held.toList(); held.clear()
        replaying = true
        try {
            val m = KeyboardFocusManager.getCurrentKeyboardFocusManager()
            keys.forEach { k -> m.redispatchEvent(m.focusOwner ?: k.component, k) }
        } finally { replaying = false }
    }
}

// A pad of number keys drawn on the screen takes the keyboard's too, while it is on show; Enter is its Done, where it has one.
@Composable
fun TypedKeys(enter: (() -> Unit)? = null, press: (String) -> Unit) {
    val now by rememberUpdatedState(press)
    val done by rememberUpdatedState(enter)
    val pad = remember { Keys.Pad({ done?.let { it(); true } ?: false }) { now(it) } }
    DisposableEffect(pad) { Keys.pads += pad; onDispose { Keys.pads -= pad } }
}
