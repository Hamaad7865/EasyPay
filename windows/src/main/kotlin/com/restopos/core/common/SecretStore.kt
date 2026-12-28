package com.restopos.core.common

import android.content.Context
import com.sun.jna.platform.win32.Crypt32Util
import java.io.File
import java.util.Base64
import java.util.Properties
import java.util.concurrent.ConcurrentHashMap

// Where the session cookies and the API token live on a computer: sealed by
// Windows itself (DPAPI) for the person signed in to it, so the file is of no
// use to another account or on another computer. Where Windows will not seal,
// nothing is written: the secrets stay in memory and the till signs in again
// after a restart, as on a tablet with no keystore.
class SecretStore(context: Context, file: String = "secrets") {
    private val at = File(context.filesDir, "$file.properties")
    private val memory = ConcurrentHashMap<String, String>()

    fun get(name: String): String? {
        memory[name]?.let { return it }
        val sealed = synchronized(LOCK) { read().getProperty(name) } ?: return null
        return runCatching { String(Crypt32Util.cryptUnprotectData(Base64.getDecoder().decode(sealed)), Charsets.UTF_8) }.getOrNull()?.also { memory[name] = it }
    }

    fun put(name: String, value: String) {
        memory[name] = value
        val sealed = runCatching { Base64.getEncoder().encodeToString(Crypt32Util.cryptProtectData(value.toByteArray(Charsets.UTF_8))) }.getOrNull() ?: return
        change { it.setProperty(name, sealed) }
    }

    fun remove(name: String) {
        memory.remove(name)
        change { it.remove(name) }
    }

    private fun read() = Properties().apply { if (at.isFile) runCatching { at.inputStream().use { load(it) } } }

    // on the disk whole before this returns: written beside, then put in its place
    private fun change(how: (Properties) -> Unit) = synchronized(LOCK) {
        runCatching {
            val p = read().also(how)
            at.parentFile.mkdirs()
            val beside = File(at.path + ".new")
            beside.outputStream().use { p.store(it, null); it.fd.sync() }
            java.nio.file.Files.move(beside.toPath(), at.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
        }
        Unit
    }

    private companion object { val LOCK = Any() }
}
