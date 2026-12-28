package com.restopos.windows

import com.sun.jna.platform.win32.Advapi32Util
import com.sun.jna.platform.win32.WinReg.HKEY_LOCAL_MACHINE

// A device paired with this computer that offers a serial port over Bluetooth, and the COM port Windows gave it.
class PairedPort(val name: String?, val address: String, val port: String)

object PairedPorts {
    private const val ENUM = "SYSTEM\\CurrentControlSet\\Enum\\BTHENUM"
    private var held: List<PairedPort> = emptyList()
    private var at = 0L

    @Synchronized fun now(): List<PairedPort> {
        if (System.currentTimeMillis() - at < 5000) return held
        held = runCatching { look() }.getOrDefault(emptyList())
        at = System.currentTimeMillis()
        return held
    }

    // "...&0&001122AABBCC_C00000000": the device's address, in the name Windows gives the port's own entry.
    // Twelve noughts is the port that waits for others to connect, which is no printer.
    private val ADDRESS = Regex("&([0-9A-Fa-f]{12})_")
    fun addressOf(entry: String): String? = ADDRESS.find(entry)?.groupValues?.get(1)?.uppercase()?.takeIf { it != "000000000000" }

    private fun look(): List<PairedPort> {
        if (!Advapi32Util.registryKeyExists(HKEY_LOCAL_MACHINE, ENUM)) return emptyList()
        val keys = Advapi32Util.registryGetKeys(HKEY_LOCAL_MACHINE, ENUM)
        fun text(path: String, value: String): String? =
            runCatching { if (Advapi32Util.registryValueExists(HKEY_LOCAL_MACHINE, path, value)) Advapi32Util.registryGetStringValue(HKEY_LOCAL_MACHINE, path, value) else null }.getOrNull()
        val names = keys.filter { it.startsWith("Dev_", true) }.associate { k ->
            k.drop(4).uppercase() to Advapi32Util.registryGetKeys(HKEY_LOCAL_MACHINE, "$ENUM\\$k").firstNotNullOfOrNull { text("$ENUM\\$k\\$it", "FriendlyName") }
        }
        return keys.filter { it.startsWith("{00001101-", true) }.flatMap { k ->
            Advapi32Util.registryGetKeys(HKEY_LOCAL_MACHINE, "$ENUM\\$k").mapNotNull { entry ->
                val address = addressOf(entry) ?: return@mapNotNull null
                val port = text("$ENUM\\$k\\$entry\\Device Parameters", "PortName") ?: return@mapNotNull null
                PairedPort(names[address], address.chunked(2).joinToString(":"), port)
            }
        }.distinctBy { it.address }
    }
}
