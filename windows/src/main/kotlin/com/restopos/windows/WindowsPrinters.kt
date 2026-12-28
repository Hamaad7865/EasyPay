package com.restopos.windows

import com.sun.jna.Memory
import com.sun.jna.platform.win32.WinNT.HANDLE
import com.sun.jna.platform.win32.WinNT.HANDLEByReference
import com.sun.jna.platform.win32.Winspool
import com.sun.jna.platform.win32.Winspool.PRINTER_INFO_2
import com.sun.jna.ptr.IntByReference
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.io.File

// A printer installed in Windows, by the name Windows shows for it.
class WindowsPrinter(val name: String, val port: String, val isDefault: Boolean, val offline: Boolean = false)

// The printers of this computer. Those that print to no paper (a PDF, a fax,
// OneNote) are not among them: a receipt sent there would be lost in silence.
object WindowsPrinters {
    private val MADE_UP = listOf("pdf", "xps", "onenote", "fax", "send to")
    private val NOWHERE = setOf("PORTPROMPT:", "NUL:", "FILE:", "SHRFAX:", "XPSPORT:")
    private val RECEIPT = Regex("(?i)thermal|receipt|\\bpos\\b|\\bpos-?\\d|esc/?pos|\\btm-|\\btsp|xprinter|\\bxp-|bixolon|\\bsrp|rongta|\\brp\\d|\\bstar\\b|citizen ct|\\b(58|80) ?mm|generic / text")

    private var held: List<WindowsPrinter> = emptyList()
    private var at = 0L

    // The one the person at the till chose (Settings, Printers), by name; blank: the till finds it itself.
    private var file: File? = null
    private val _chosen = MutableStateFlow("")
    val chosen: StateFlow<String> = _chosen
    fun keepIn(folder: File) {
        file = File(folder, "receipt-printer.txt")
        _chosen.value = runCatching { file!!.readText().trim() }.getOrDefault("")
    }
    fun choose(name: String) {
        _chosen.value = name
        runCatching { file?.apply { parentFile.mkdirs() }?.writeText(name) }
        synchronized(this) { at = 0 }
    }

    fun real(name: String, port: String): Boolean {
        val n = name.lowercase()
        return MADE_UP.none { it in n } && port.uppercase() !in NOWHERE
    }

    // The order the till takes them in: the one chosen, then one that by its
    // name prints receipts, then Windows's own default, then the rest.
    fun order(list: List<WindowsPrinter>, chosen: String): List<WindowsPrinter> = list.sortedWith(
        compareBy({ if (it.name == chosen) 0 else if (prints(it.name)) 1 else if (it.isDefault) 2 else 3 }, { it.name.lowercase() }),
    )

    // every real one Windows has, for picking among them
    fun all(): List<WindowsPrinter> = look()
    // Those that are there now, in the order above.
    fun ready(): List<WindowsPrinter> = order(look().filter { !it.offline }, chosen.value)

    fun prints(name: String) = RECEIPT.containsMatchIn(name)
    // Those a receipt may go to: the one chosen and no other (with it switched
    // off, a receipt must not come out of the office's printer instead); with
    // none chosen, those that by their name print receipts.
    fun <T> forReceipts(seen: List<T>, name: (T) -> String): List<T> = chosen.value.let { c ->
        if (c.isNotEmpty()) seen.filter { name(it) == c } else seen.filter { prints(name(it)) }
    }
    fun missing(): String = if (chosen.value.isNotEmpty()) "${chosen.value} is switched off or not plugged into this computer."
        else "No receipt printer was found on this computer. Choose it in Settings, Printers."

    @Synchronized private fun look(): List<WindowsPrinter> {
        if (System.currentTimeMillis() - at < 2000) return held
        held = runCatching { ask() }.getOrDefault(emptyList()).filter { real(it.name, it.port) }
        at = System.currentTimeMillis()
        return held
    }

    private fun ask(): List<WindowsPrinter> {
        val flags = Winspool.PRINTER_ENUM_LOCAL or Winspool.PRINTER_ENUM_CONNECTIONS
        val need = IntByReference(); val count = IntByReference()
        Winspool.INSTANCE.EnumPrinters(flags, null, 2, null, 0, need, count)
        if (need.value <= 0) return emptyList()
        val mem = Memory(need.value.toLong())
        if (!Winspool.INSTANCE.EnumPrinters(flags, null, 2, mem, need.value, need, count) || count.value == 0) return emptyList()
        val first = com.sun.jna.Structure.newInstance(PRINTER_INFO_2::class.java, mem); first.read()
        val default = javax.print.PrintServiceLookup.lookupDefaultPrintService()?.name
        @Suppress("UNCHECKED_CAST")
        return (first.toArray(count.value) as Array<PRINTER_INFO_2>).map {
            // 0x400: "Use printer offline", which Windows sets by itself when a USB printer is unplugged or off;
            // 0x80: the status the driver gives for the same
            WindowsPrinter(it.pPrinterName.orEmpty(), it.pPortName.orEmpty(), it.pPrinterName == default, (it.Attributes and 0x400) != 0 || (it.Status and 0x80) != 0)
        }
    }
}

// One paper sent to a printer as it is (RAW): no driver draws it again.
class SpoolJob private constructor(private val printer: HANDLE) {
    fun write(bytes: ByteArray, at: Int, count: Int): Int {
        val m = Memory(count.toLong()).apply { write(0, bytes, at, count) }
        val sent = IntByReference()
        return if (Spooler.INSTANCE.WritePrinter(printer, m, count, sent)) sent.value else -1
    }
    fun finish() { Spooler.INSTANCE.EndPagePrinter(printer); Spooler.INSTANCE.EndDocPrinter(printer); Winspool.INSTANCE.ClosePrinter(printer) }
    fun drop() { Spooler.INSTANCE.AbortPrinter(printer); Winspool.INSTANCE.ClosePrinter(printer) }

    companion object {
        // `file`: where a printer that writes files puts this one, instead of asking
        fun start(name: String, file: String? = null): SpoolJob? {
            val h = HANDLEByReference()
            if (!Winspool.INSTANCE.OpenPrinter(name, h, null)) return null
            val doc = DocInfo().apply { pDocName = "EasyPay"; pOutputFile = file; pDatatype = "RAW" }
            if (Spooler.INSTANCE.StartDocPrinter(h.value, 1, doc) == 0) { Winspool.INSTANCE.ClosePrinter(h.value); return null }
            if (!Spooler.INSTANCE.StartPagePrinter(h.value)) { Spooler.INSTANCE.EndDocPrinter(h.value); Winspool.INSTANCE.ClosePrinter(h.value); return null }
            return SpoolJob(h.value)
        }
    }
}

// DOC_INFO_1
@com.sun.jna.Structure.FieldOrder("pDocName", "pOutputFile", "pDatatype")
class DocInfo : com.sun.jna.Structure(com.sun.jna.win32.W32APITypeMapper.UNICODE) {
    @JvmField var pDocName: String? = null
    @JvmField var pOutputFile: String? = null
    @JvmField var pDatatype: String? = null
}

// what of winspool.drv the library does not have
interface Spooler : com.sun.jna.win32.StdCallLibrary {
    fun StartDocPrinter(printer: HANDLE, level: Int, doc: DocInfo): Int
    fun StartPagePrinter(printer: HANDLE): Boolean
    fun WritePrinter(printer: HANDLE, bytes: Memory, count: Int, written: IntByReference): Boolean
    fun EndPagePrinter(printer: HANDLE): Boolean
    fun EndDocPrinter(printer: HANDLE): Boolean
    fun AbortPrinter(printer: HANDLE): Boolean
    companion object { val INSTANCE: Spooler by lazy { com.sun.jna.Native.load("winspool.drv", Spooler::class.java, com.sun.jna.win32.W32APIOptions.UNICODE_OPTIONS) } }
}
