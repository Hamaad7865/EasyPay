package android.hardware.display

import android.os.Handler
import java.awt.GraphicsDevice
import java.awt.GraphicsEnvironment
import javax.swing.Timer

class Display(val displayId: Int, val name: String, val device: GraphicsDevice)

// The monitors beside the one the till is on, for a customer display on a cable.
class DisplayManager {
    interface DisplayListener {
        fun onDisplayAdded(displayId: Int)
        fun onDisplayRemoved(displayId: Int)
        fun onDisplayChanged(displayId: Int)
    }

    fun getDisplays(category: String): Array<Display> {
        if (GraphicsEnvironment.isHeadless()) return emptyArray()
        val all = GraphicsEnvironment.getLocalGraphicsEnvironment()
        val main = all.defaultScreenDevice
        return all.screenDevices.filter { it != main }.mapIndexed { i, d ->
            val s = d.defaultConfiguration.bounds
            Display(i + 1, "Screen ${i + 2}, ${s.width} x ${s.height}", d)
        }.toTypedArray()
    }

    // Java says nothing when a monitor is plugged in: looked for every 2 seconds while someone wants to know
    private val watching = HashMap<DisplayListener, Timer>()
    fun registerDisplayListener(l: DisplayListener, on: Handler?) {
        var held = getDisplays(DISPLAY_CATEGORY_PRESENTATION).map { it.name }
        watching[l] = Timer(2000) {
            val now = getDisplays(DISPLAY_CATEGORY_PRESENTATION).map { it.name }
            if (now != held) { val more = now.size > held.size; held = now; if (more) l.onDisplayAdded(now.size) else l.onDisplayRemoved(now.size) }
        }.apply { start() }
    }
    fun unregisterDisplayListener(l: DisplayListener) { watching.remove(l)?.stop() }

    companion object { const val DISPLAY_CATEGORY_PRESENTATION = "presentation" }
}
