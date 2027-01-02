@file:OptIn(InternalComposeUiApi::class)
package com.restopos.windows

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asComposeCanvas
import androidx.compose.ui.input.pointer.PointerButton
import androidx.compose.ui.input.pointer.PointerButtons
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.platform.PlatformContext
import androidx.compose.ui.scene.CanvasLayersComposeScene
import androidx.compose.ui.scene.ComposeScene
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsOwner
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.Dispatchers
import org.jetbrains.skia.Surface
import java.awt.event.KeyEvent
import java.io.File
import javax.swing.JPanel
import javax.swing.SwingUtilities

// Somebody at the till, with no screen: the till is drawn into memory on the
// same thread its window is, tapped by the words on its keys, and photographed
// into build/shots. Nothing of it shows on the computer it runs on.
class Hand private constructor(private val scene: ComposeScene, private val owners: List<SemanticsOwner>, private val surface: Surface, private val height: Int, folder: String, private val broke: () -> Throwable?) {
    private val out = File(System.getProperty("easypay.shots") ?: "build/shots", folder).apply { deleteRecursively(); mkdirs() }

    private fun <T> ui(work: () -> T): T {
        var r: Result<T>? = null
        SwingUtilities.invokeAndWait { r = runCatching(work) }
        return r!!.getOrThrow()
    }
    private fun draw() = ui { surface.canvas.clear(0xFF000000.toInt()); scene.render(surface.canvas.asComposeCanvas(), System.nanoTime()) }
    fun wait(ms: Int = 350) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { draw(); broke()?.let { throw AssertionError("the till stopped: $it", it) }; Thread.sleep(12) }
    }

    private class Node(val words: String, val node: SemanticsNode, val x: Float, val y: Float)
    private fun words(n: SemanticsNode): String =
        (n.config.getOrNull(SemanticsProperties.EditableText)?.text ?: n.config.getOrNull(SemanticsProperties.Text).orEmpty().joinToString(" ") { it.text }).trim()
    private fun nodes(): List<SemanticsNode> = ui {
        val all = ArrayList<SemanticsNode>()
        fun walk(n: SemanticsNode) { all += n; n.children.forEach { walk(it) } }
        owners.toList().forEach { walk(it.unmergedRootSemanticsNode) }
        all.filter { it.boundsInWindow.let { b -> b.width > 0 && b.height > 0 } }
    }
    private fun written(): List<Node> = nodes().let { l -> ui { l.map { Node(words(it), it, it.boundsInWindow.center.x, it.boundsInWindow.center.y) }.filter { it.words.isNotEmpty() } } }

    fun all(): List<String> = written().map { it.words }
    fun has(text: String) = all().any { it.contains(text) }
    // what does not show in full: words that ended in "…" or ran out of their place
    fun cut(): List<String> = nodes().let { l -> ui { l.filter { n ->
        val got = ArrayList<androidx.compose.ui.text.TextLayoutResult>()
        n.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(got)
        got.any { t -> (0 until t.lineCount).any { t.isLineEllipsized(it) || t.getLineRight(it) - t.getLineLeft(it) > t.size.width + 2 } }
    }.map { words(it) } } }
    fun until(text: String, ms: Int = 8000) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { if (has(text)) return; wait(120) }
        lost("\"$text\" never came")
    }
    fun gone(text: String) { if (has(text)) lost("\"$text\" is still there") }
    fun lost(why: String): Nothing { shot("LOST"); error("$why. On the screen: " + all().joinToString(" | ").take(3500)) }

    // the last one with these words: what is on top was drawn last
    fun tap(text: String, part: Boolean = false, first: Boolean = false, wait: Int = 350) {
        fun find() = written().filter { if (part) it.words.contains(text) else it.words == text }
        var at = find()
        for (i in 1..30) { if (at.isNotEmpty()) break; wait(120); at = find() }
        if (at.isEmpty()) lost("no \"$text\" to tap")
        val n = if (first) at.first() else at.last()
        // a message lies over the keys at the foot of the screen for some seconds, and would take the tap
        if (n.y > height * 0.85f) for (i in 1..60) { if (com.restopos.core.ui.Toaster.text.value == null) break; wait(100) }
        click(n.x, n.y); wait(wait)
    }
    fun maybe(text: String) { if (all().any { it == text }) tap(text) }
    fun click(x: Float, y: Float) {
        val on = Offset(x, y)
        ui { scene.sendPointerEvent(PointerEventType.Move, on) }
        ui { scene.sendPointerEvent(PointerEventType.Press, on, buttons = PointerButtons(isPrimaryPressed = true), button = PointerButton.Primary) }
        draw(); Thread.sleep(30)
        ui { scene.sendPointerEvent(PointerEventType.Release, on, buttons = PointerButtons(), button = PointerButton.Primary) }
    }
    // held and moved, as a finger on the screen moves a list
    fun drag(x: Float, y: Float, dy: Float, dx: Float = 0f) {
        ui { scene.sendPointerEvent(PointerEventType.Move, Offset(x, y)) }
        ui { scene.sendPointerEvent(PointerEventType.Press, Offset(x, y), buttons = PointerButtons(isPrimaryPressed = true), button = PointerButton.Primary) }
        repeat(12) { i -> ui { scene.sendPointerEvent(PointerEventType.Move, Offset(x + dx * (i + 1) / 12, y + dy * (i + 1) / 12), buttons = PointerButtons(isPrimaryPressed = true)) }; draw(); Thread.sleep(16) }
        ui { scene.sendPointerEvent(PointerEventType.Release, Offset(x + dx, y + dy), buttons = PointerButtons(), button = PointerButton.Primary) }
        wait()
    }
    fun wheel(x: Float, y: Float, notches: Float) {
        ui { scene.sendPointerEvent(PointerEventType.Scroll, Offset(x, y), scrollDelta = Offset(0f, notches)) }
        wait()
    }
    fun place(text: String): Offset = written().last { it.words == text }.let { Offset(it.x, it.y) }

    fun changes(): List<Offset> = written().filter { it.words == "Change" }.map { Offset(it.x, it.y) }.sortedBy { it.y }
    fun placeOf(text: String, where: (Offset) -> Boolean): Offset? = written().filter { it.words == text }.map { Offset(it.x, it.y) }.lastOrNull(where)

    fun type(text: String, field: Int = 0) {
        val f = nodes().filter { n -> ui { n.config.getOrNull(SemanticsActions.SetText) != null } }.getOrNull(field) ?: lost("no field $field")
        ui { f.config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(text)) }
        wait()
    }
    // the computer's own number keys, as the window hands them on when no field takes them
    fun keys(text: String) {
        val on = JPanel()
        text.forEach { c -> ui { Keys.left(KeyEvent(on, KeyEvent.KEY_TYPED, System.currentTimeMillis(), 0, 0, c)) }; wait(60) }
        wait()
    }
    // a scanner: the keys of the code, 5 ms apart, and Enter; what the till does not keep is typed on
    fun scan(code: String) {
        val on = JPanel(); var at = System.currentTimeMillis()
        ui {
            code.forEach { c -> at += 5; val e = KeyEvent(on, KeyEvent.KEY_TYPED, at, 0, 0, c); if (!Keys.take(e)) Keys.left(e) }
            val e = KeyEvent(on, KeyEvent.KEY_PRESSED, at + 5, 0, KeyEvent.VK_ENTER, '\n'); if (!Keys.take(e)) Keys.left(e)
            Keys.take(KeyEvent(on, KeyEvent.KEY_RELEASED, at + 6, 0, KeyEvent.VK_ENTER, '\n'))
        }
        wait(700)
    }
    // Esc and Enter: what is on the screen has it first (a pop-up closes), then the till, as in the window
    fun back() = press(KeyEvent.VK_ESCAPE, androidx.compose.ui.input.key.Key.Escape)
    fun enter() = press(KeyEvent.VK_ENTER, androidx.compose.ui.input.key.Key.Enter)
    private fun press(code: Int, key: androidx.compose.ui.input.key.Key) {
        val e = KeyEvent(JPanel(), KeyEvent.KEY_PRESSED, System.currentTimeMillis(), 0, code, KeyEvent.CHAR_UNDEFINED)
        ui {
            if (!scene.sendKeyEvent(androidx.compose.ui.input.key.KeyEvent(key, androidx.compose.ui.input.key.KeyEventType.KeyDown))) Keys.left(e)
            scene.sendKeyEvent(androidx.compose.ui.input.key.KeyEvent(key, androidx.compose.ui.input.key.KeyEventType.KeyUp))
        }
        wait()
    }
    // the words brought into view with the wheel, where the list is long: the pointer over x, y
    fun seek(text: String, x: Float, y: Float) {
        repeat(12) { if (written().any { it.words == text && it.x < x + 200 && it.y < height - 12 }) return; wheel(x, y, 2f) }
        lost("no \"$text\" to scroll to")
    }

    private var n = 0
    fun shot(name: String) {
        draw()
        File(out, "%02d-%s.png".format(++n, name)).writeBytes(ui { surface.makeImageSnapshot().encodeToData()!!.bytes })
    }

    companion object {
        fun at(context: Context, folder: String, width: Int = 1366, height: Int = 768, what: @Composable () -> Unit = { Till(context) }, work: Hand.() -> Unit) {
            val owners = java.util.concurrent.CopyOnWriteArrayList<SemanticsOwner>()
            var broke: Throwable? = null
            lateinit var scene: ComposeScene
            // a window gives its content this
            val alive = object : LifecycleOwner { override val lifecycle = LifecycleRegistry(this) }
            SwingUtilities.invokeAndWait {
                alive.lifecycle.currentState = Lifecycle.State.RESUMED
                val platform = object : PlatformContext by PlatformContext.Empty {
                    override val windowInfo = object : androidx.compose.ui.platform.WindowInfo {
                        override val isWindowFocused = true
                        override val containerSize = IntSize(width, height)
                    }
                    override val semanticsOwnerListener = object : PlatformContext.SemanticsOwnerListener {
                        override fun onSemanticsOwnerAppended(semanticsOwner: SemanticsOwner) { owners += semanticsOwner }
                        override fun onSemanticsOwnerRemoved(semanticsOwner: SemanticsOwner) { owners -= semanticsOwner }
                        override fun onSemanticsChange(semanticsOwner: SemanticsOwner) {}
                        override fun onLayoutChange(semanticsOwner: SemanticsOwner, semanticsNodeId: Int) {}
                    }
                }
                scene = CanvasLayersComposeScene(
                    density = Density(1f), size = IntSize(width, height),
                    coroutineContext = Dispatchers.Main + CoroutineExceptionHandler { _, e -> broke = broke ?: e }, platformContext = platform,
                )
                scene.setContent { CompositionLocalProvider(LocalLifecycleOwner provides alive) { what() } }
            }
            try { Hand(scene, owners, Surface.makeRasterN32Premul(width, height), height, folder) { broke }.apply { wait(1200); work() } }
            finally { SwingUtilities.invokeAndWait { scene.close() } }
        }
    }
}
