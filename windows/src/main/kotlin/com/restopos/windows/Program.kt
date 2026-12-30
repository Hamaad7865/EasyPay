package com.restopos.windows

import com.restopos.app.BuildConfig
import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileLock
import kotlin.system.exitProcess

// The program itself: where it keeps its things, that it runs once, and how it starts again.
object Program {
    // Apart from the first Windows till's folder (EasyPay), and from the folder the installer puts the program
    // in (EasyPay Till), which an update or an uninstall empties: a sale must never lie there.
    private val local get() = System.getenv("LOCALAPPDATA") ?: System.getProperty("user.home")
    val home: File by lazy {
        System.getProperty("easypay.data")?.let { File(it) }
            ?: File(local, "${BuildConfig.PROGRAM} Data")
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

    // ---- its own update ----
    private val said get() = File(home, "update.txt")

    // Hands the installer that was fetched to Windows and closes the till, whose files it replaces. A few lines
    // of script outlive the till: they wait until it is gone, let Windows Installer work with nothing to answer,
    // write down how it went, and open the till again: the new one when it is installed, else this one as it was.
    // The till that is opened may lie elsewhere than this one, which can be a copy run from any folder.
    fun install(file: File) {
        val old = exe
        if (old == null) { ProcessBuilder("msiexec", "/i", file.path).start(); exitProcess(0) }
        val name = File(old).nameWithoutExtension
        val script = File(file.parentFile, "install.cmd").apply { writeText(INSTALL.replace("\n", "\r\n")) }
        val me = ProcessHandle.current()
        // the program is two processes, the one Windows started and the till within it, and both hold its files
        val both = listOf(me.pid()) + listOfNotNull(me.parent().orElse(null)?.takeIf { it.info().command().orElse("").equals(old, true) }?.pid())
        // (.\: some computers are set never to look for a program in the folder they are in)
        // names go by the environment, not in the script: a folder may be called anything, in any alphabet
        ProcessBuilder(System.getenv("ComSpec") ?: "cmd.exe", "/d", "/c", ".\\" + script.name).directory(script.parentFile).apply {
            environment().apply {
                remove("_JPACKAGE_LAUNCHER") // the launcher's own note to itself, not for the next one
                put("TILL_MSI", file.path); put("TILL_LOG", File(home, "update.log").path); put("TILL_SAID", said.path)
                put("TILL_OLD", old); put("TILL_NEW", File(local, "$name\\$name.exe").path)
                put("TILL_PID", both.first().toString()); put("TILL_PID2", both.last().toString())
            }
            redirectOutput(ProcessBuilder.Redirect.DISCARD); redirectError(ProcessBuilder.Redirect.DISCARD)
        }.start()
        exitProcess(0)
    }

    // What the script wrote down, once: null when no update was tried, 0 when it went well, else what Windows
    // Installer answered (1602: somebody pressed Cancel). The file that was fetched goes with it.
    fun updated(): Int? {
        val code = said.takeIf { it.isFile }?.let { f -> f.readText().trim().toIntOrNull().also { f.delete() } } ?: return null
        return if (code == 3010) 0 else code // done, and Windows would like to be restarted some time
    }

    private val INSTALL = """
        @echo off
        set /a n=0
        :wait
        set /a n+=1
        if %n% gtr 60 goto go
        "%SystemRoot%\System32\tasklist.exe" /nh /fi "PID eq %TILL_PID%" | "%SystemRoot%\System32\find.exe" "%TILL_PID%" >nul && goto more
        "%SystemRoot%\System32\tasklist.exe" /nh /fi "PID eq %TILL_PID2%" | "%SystemRoot%\System32\find.exe" "%TILL_PID2%" >nul && goto more
        goto go
        :more
        "%SystemRoot%\System32\ping.exe" -n 2 127.0.0.1 >nul
        goto wait
        :go
        "%SystemRoot%\System32\msiexec.exe" /i "%TILL_MSI%" /passive /norestart /l* "%TILL_LOG%"
        set code=%errorlevel%
        >"%TILL_SAID%" echo %code%
        set "run=%TILL_OLD%"
        if "%code%"=="0" if exist "%TILL_NEW%" set "run=%TILL_NEW%"
        if "%code%"=="3010" if exist "%TILL_NEW%" set "run=%TILL_NEW%"
        start "" /d "%SystemRoot%" "%run%" & exit
    """.trimIndent() + "\n"
}
