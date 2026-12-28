@file:Suppress("UNUSED_PARAMETER")
package android.hardware.input

// Windows gives the till one keyboard: every keyboard and scanner joined to
// the computer types through it, and Java is not told which of them a key
// came from (com.restopos.windows.Keys tells a scan from typing by its speed).
class InputManager {
    interface InputDeviceListener {
        fun onInputDeviceAdded(deviceId: Int)
        fun onInputDeviceRemoved(deviceId: Int)
        fun onInputDeviceChanged(deviceId: Int)
    }
    fun registerInputDeviceListener(l: InputDeviceListener, on: Any?) {}
    fun unregisterInputDeviceListener(l: InputDeviceListener) {}
}
