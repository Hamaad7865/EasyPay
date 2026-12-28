@file:Suppress("unused", "UNUSED_PARAMETER")
// The few pieces of Android the till's source names, as Windows has them.
// Only what the till calls is here: a call to anything else does not compile,
// and is answered here on purpose or edited out (windows/edits).
package android.content

import android.net.Uri
import java.awt.Desktop
import java.io.File
import java.io.InputStream
import java.net.URI

open class Context(home: File) {
    val filesDir: File = File(home, "files").apply { mkdirs() }
    val cacheDir: File = File(home, "cache").apply { mkdirs() }
    val contentResolver = ContentResolver()
    val packageName = "com.restopos.app"
    private val databases = File(home, "databases").apply { mkdirs() }
    fun getDatabasePath(name: String) = File(databases, name)

    private val services = HashMap<Class<*>, Any?>()
    @Suppress("UNCHECKED_CAST")
    fun <T> getSystemService(type: Class<T>): T = services.getOrPut(type) {
        when (type) {
            android.net.ConnectivityManager::class.java -> android.net.ConnectivityManager()
            android.hardware.display.DisplayManager::class.java -> android.hardware.display.DisplayManager()
            android.hardware.usb.UsbManager::class.java -> android.hardware.usb.UsbManager()
            android.bluetooth.BluetoothManager::class.java -> android.bluetooth.BluetoothManager()
            android.hardware.input.InputManager::class.java -> android.hardware.input.InputManager()
            else -> null
        }
    } as T
    fun getSystemService(name: String): Any? = if (name == USB_SERVICE) getSystemService(android.hardware.usb.UsbManager::class.java) else null

    fun checkSelfPermission(name: String): Int = android.content.pm.PackageManager.PERMISSION_GRANTED

    // An address is opened by the program Windows has for it: the browser, the mail program, Settings.
    fun startActivity(intent: Intent) {
        val to = intent.data?.toString() ?: error("nothing to open")
        if (intent.action == Intent.ACTION_INSTALL) return com.restopos.windows.Program.install(intent.data!!.file()!!)
        if (to.startsWith("file:")) Desktop.getDesktop().open(File(URI(to)))
        else if (to.startsWith("ms-settings:")) { ProcessBuilder("explorer.exe", to).start() }
        else Desktop.getDesktop().browse(URI(to))
    }

    companion object { const val USB_SERVICE = "usb" }
}

class ContentResolver {
    fun openInputStream(from: Uri): InputStream? = from.file()?.takeIf { it.isFile }?.inputStream()
}

class Intent(val action: String, var data: Uri? = null) {
    // a page of Windows's own Settings is named by its action alone
    init { if (data == null && action.startsWith("ms-settings:")) data = Uri.parse(action) }
    fun setPackage(name: String): Intent = this
    fun addFlags(flags: Int): Intent = this

    companion object {
        const val FLAG_ACTIVITY_NEW_TASK = 0
        const val ACTION_VIEW = "view"
        const val ACTION_INSTALL = "install"
    }
}
