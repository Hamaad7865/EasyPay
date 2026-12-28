@file:Suppress("UNUSED_PARAMETER", "PropertyName")
package android.bluetooth

import com.restopos.windows.PairedPort
import com.restopos.windows.PairedPorts
import com.fazecast.jSerialComm.SerialPort
import java.io.IOException
import java.io.OutputStream
import java.util.UUID

// A Bluetooth printer paired in Windows has a COM port of its own ("Standard
// Serial over Bluetooth link"): printing to it is writing to that port.
class BluetoothManager { val adapter: BluetoothAdapter? get() = BluetoothAdapter() }

class BluetoothAdapter internal constructor() {
    val isEnabled = true
    val bondedDevices: Set<BluetoothDevice> get() = PairedPorts.now().map { BluetoothDevice(it) }.toSet()
    fun cancelDiscovery() = true
}
class BluetoothDevice internal constructor(private val at: PairedPort) {
    val name: String? get() = at.name
    val address: String get() = at.address
    val bluetoothClass: BluetoothClass? = null
    fun createRfcommSocketToServiceRecord(service: UUID) = BluetoothSocket(at.port)
}
class BluetoothClass(val majorDeviceClass: Int) { object Device { object Major { const val IMAGING = 0x600 } } }
class BluetoothSocket internal constructor(name: String) {
    private val port: SerialPort = SerialPort.getCommPort(name)
    val outputStream: OutputStream get() = port.outputStream
    fun connect() {
        port.setComPortParameters(9600, 8, SerialPort.ONE_STOP_BIT, SerialPort.NO_PARITY)
        port.setComPortTimeouts(SerialPort.TIMEOUT_WRITE_BLOCKING, 0, 10_000)
        if (!port.openPort()) throw IOException("The printer's port did not open")
    }
    fun close() { port.closePort() }
}
