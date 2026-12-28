package android.view

class InputDevice private constructor() {
    val descriptor = SCANNER
    val name = "Barcode scanner"
    val isVirtual = false
    val isExternal = true
    val vendorId = 0
    val productId = 0

    companion object {
        const val SCANNER = "windows-keyboard"
        private val ONE = InputDevice()
        fun getDeviceIds(): IntArray = intArrayOf(1)
        fun getDevice(id: Int): InputDevice? = ONE
    }
}
