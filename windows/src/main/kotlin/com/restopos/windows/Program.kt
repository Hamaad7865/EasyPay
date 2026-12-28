package com.restopos.windows

import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileLock
import kotlin.system.exitProcess

// The program itself: where it keeps its things, that it runs once, and how it starts again.
object Program {
    // Apart from the first Windows till's folder (EasyPay), and from the folder the installer puts the program
    // in (EasyPay Till), which an update or an uninstall empties: a sale must never lie there.
    val home: File by lazy {
        System.getProperty("easypay.data")?.let { File(it) }
            ?: File(System.getenv("LOCALAPPDATA") ?: System.getProperty("user.home"), "EasyPay Till Data")
    }

    private var lock: FileLock? = null
    private val show get() = File(home, "show")

    // False when it is open already: that one is asked to come to the front.
    fun only(): Boolean {
        home.mkdirs()
        lock = runCatching { RandomAccessFile(File(home, "open.lock"), "rw").channel.tryLock() }.getOrNull()
        if (lock == null) runCatching { show.writeText("1") }
        return lock != null
    }
    fun askedToShow(): Boolean = show.isFile && show.delete()

    // the installed program's own file; null when it runs from the project
    private val exe: String? get() = System.getProperty("jpackage.app-path")

    fun startAgain() {
        runCatching { lock?.release() }
        val command = exe?.let { listOf(it) } ?: run {
            val java = File(System.getProperty("java.home"), "bin/java.exe").path
            listOf(java, "-Deasypay.data=${home.path}", "-cp", System.getProperty("java.class.path"), "com.restopos.app.WindowsMainKt")
        }
        // a moment's wait is not needed: the new one takes the lock this one has let go
        ProcessBuilder(command).start()
        exitProcess(0)
    }

    // Opens the installer that was fetched and closes the till, whose files it replaces.
    fun install(file: File) {
        if (file.extension.equals("msi", true)) ProcessBuilder("msiexec", "/i", file.path).start()
        else ProcessBuilder(file.path).start()
        exitProcess(0)
    }
}
