@file:Suppress("UNUSED_PARAMETER")
package android.hardware.usb

import android.app.PendingIntent
import com.restopos.windows.SpoolJob
import com.restopos.windows.WindowsPrinter
import com.restopos.windows.WindowsPrinters

object UsbConstants {
    const val USB_CLASS_PRINTER = 7
    const val USB_ENDPOINT_XFER_BULK = 2
    const val USB_DIR_OUT = 0
}

// "Plugged in by USB" on a tablet is "installed in Windows" on a computer: a
// printer Windows prints to is found here under the name Windows shows for
// it, and what the till sends goes to it untouched (RAW), as down the cable.
class UsbManager {
    val deviceList: Map<String, UsbDevice>
        get() = WindowsPrinters.ready().mapIndexed { i, p -> UsbDevice("%03d %s".format(i, p.name), p) }.associateBy { it.deviceName }
    fun hasPermission(d: UsbDevice) = true
    fun requestPermission(d: UsbDevice, ask: PendingIntent) {}
    fun openDevice(d: UsbDevice): UsbDeviceConnection? = UsbDeviceConnection(d.printer)
}

// deviceName: in the order the till should take them (WindowsPrinters.ready), which is by this name
class UsbDevice(val deviceName: String, internal val printer: WindowsPrinter) {
    // a printer has no such numbers here: its name's own, never nought, so the same printer is known again
    val vendorId: Int = (printer.name.hashCode() and 0xFFFF) or 1
    val productId: Int = (printer.name.hashCode() ushr 16) or 1
    val productName: String? get() = printer.name
    val serialNumber: String? get() = printer.name
    val interfaceCount = 1
    fun getInterface(i: Int) = UsbInterface()
}
class UsbInterface internal constructor() {
    val interfaceClass = UsbConstants.USB_CLASS_PRINTER
    val endpointCount = 1
    fun getEndpoint(i: Int) = UsbEndpoint()
}
class UsbEndpoint internal constructor() { val type = UsbConstants.USB_ENDPOINT_XFER_BULK; val direction = UsbConstants.USB_DIR_OUT }

class UsbDeviceConnection internal constructor(private val printer: WindowsPrinter) {
    private var job: SpoolJob? = null
    fun claimInterface(i: UsbInterface, force: Boolean): Boolean { job = SpoolJob.start(printer.name); return job != null }
    fun bulkTransfer(to: UsbEndpoint, bytes: ByteArray, at: Int, count: Int, timeout: Int): Int = job?.write(bytes, at, count) ?: -1
    fun releaseInterface(i: UsbInterface): Boolean { job?.finish(); job = null; return true }
    // closed before it was let go: something went wrong on the way, and half a paper is not printed
    fun close() { job?.drop(); job = null }
}
