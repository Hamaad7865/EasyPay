@file:Suppress("UNUSED_PARAMETER")
package com.hoho.android.usbserial.driver

import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbManager
import com.fazecast.jSerialComm.SerialPort
import com.restopos.windows.PairedPorts
import com.restopos.windows.WindowsPrinter
import java.io.IOException

// A pole display on the computer: Windows gives its USB-serial chip (or an
// old serial socket) a COM port, and the till writes to that.
class UsbSerialProber private constructor() {
    // a USB one first, then a serial socket; never a Bluetooth printer's port
    fun findAllDrivers(manager: UsbManager): List<UsbSerialDriver> {
        val bluetooth = PairedPorts.now().map { it.port.uppercase() }.toSet()
        return SerialPort.getCommPorts().filter { it.systemPortName.uppercase() !in bluetooth && !it.portDescription.contains("bluetooth", true) }
            .sortedBy { if (it.vendorID > 0 || it.descriptivePortName.contains("usb", true)) 0 else 1 }.map { UsbSerialDriver(it) }
    }
    companion object { private val ONE = UsbSerialProber(); fun getDefaultProber() = ONE }
}
class UsbSerialDriver(port: SerialPort) {
    val device = UsbDevice(port.systemPortName, WindowsPrinter(port.descriptivePortName, port.systemPortName, false))
    val ports = listOf(UsbSerialPort(port))
}
class UsbSerialPort(private val port: SerialPort) {
    fun open(c: UsbDeviceConnection) { if (!port.openPort()) throw IOException("${port.systemPortName} is in use by another program") }
    fun setParameters(baud: Int, data: Int, stop: Int, parity: Int) {
        port.setComPortParameters(baud, data, SerialPort.ONE_STOP_BIT, SerialPort.NO_PARITY)
        port.setComPortTimeouts(SerialPort.TIMEOUT_WRITE_BLOCKING, 0, 1000)
    }
    fun write(bytes: ByteArray, timeout: Int) { if (port.writeBytes(bytes, bytes.size) != bytes.size) throw IOException("not written") }
    fun close() { port.closePort() }
    companion object { const val STOPBITS_1 = 1; const val PARITY_NONE = 0 }
}
