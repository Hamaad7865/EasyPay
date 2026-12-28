package com.restopos.core.data

import android.content.Context
import android.net.Uri
import androidx.room.useReaderConnection
import androidx.room.useWriterConnection
import androidx.room.withTransaction
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import com.restopos.app.BuildConfig
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import com.restopos.windows.Program
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.time.LocalDate
import javax.inject.Inject
import javax.inject.Singleton

// A backup of this computer's till, and a till filled from one: the Android
// till's Backup with a computer's files. The file is the same file: what a
// tablet saved fills a computer, and the other way round.
//
// Restoring is offered only on a till that is not set up yet, so it never
// replaces anything. The files are put in a waiting place and the program
// starts again; they are moved into place before anything opens them.
@Singleton
class Backup @Inject constructor(
    @ApplicationContext private val context: Context,
    private val db: TillDatabase,
    private val session: SessionStore,
) {
    fun name(business: String?): String = BackupFile.name(business ?: "", LocalDate.now().toString())

    // Saves a backup to the place picked. Returns how large it is, in bytes.
    suspend fun save(to: Uri): Result<Long> = withContext(Dispatchers.IO) {
        runCatching {
            val target = to.file() ?: error("That place cannot be written to.")
            val file = context.getDatabasePath(DB)
            // what the database has not yet folded into its file is folded in first, as far as it can be
            runCatching { db.useWriterConnection { c -> c.usePrepared("PRAGMA wal_checkpoint(TRUNCATE)") { it.step() } } }
            val note = BackupFile.Note(
                madeAt = System.currentTimeMillis(), app = BuildConfig.VERSION_NAME, database = version(),
                business = session.businessName() ?: "", tenant = session.tenantId() ?: "", store = session.storeId() ?: "", device = session.deviceId() ?: "",
            )
            target.absoluteFile.parentFile?.mkdirs()
            // written beside it and then put in its place: a stick pulled out half way leaves the backup before it whole
            val beside = File(target.path + ".part")
            try {
                // nothing is written to the database while its files are copied: the copy is of one moment
                db.withTransaction {
                    beside.outputStream().use { BackupFile.write(note, mapOf(DB to file, WAL to File(file.path + "-wal"), PREFS to prefs(context)), it) }
                }
                java.nio.file.Files.move(beside.toPath(), target.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING)
            } finally { beside.delete() }
            session.setLastBackup(note.madeAt)
            target.length()
        }.recoverCatching { throw IllegalStateException(it.message?.takeIf { m -> m.length < 120 } ?: "The backup could not be saved there.") }
    }

    private suspend fun version(): Int = db.useReaderConnection { c -> c.usePrepared("PRAGMA user_version") { it.step(); it.getLong(0).toInt() } }

    // Saves a backup where the till chooses: Documents, under EasyPay.
    suspend fun saveOnTablet(name: String): Result<Pair<Long, String>> {
        val place = ownPath()
        return save(Uri.fromFile(File(own(), name))).map { it to place }.onSuccess { session.setLastBackupPlace(place) }
    }

    fun ownPath(): String = own().path

    suspend fun newestOwn(): Uri? = withContext(Dispatchers.IO) {
        own().listFiles { f -> f.isFile && f.name.endsWith(BackupFile.ENDING, ignoreCase = true) }?.maxByOrNull { it.lastModified() }?.let { Uri.fromFile(it) }
    }

    // Reads a backup into the waiting place and says what it is of. Nothing is changed yet.
    suspend fun read(from: Uri): Result<BackupFile.Note> = withContext(Dispatchers.IO) {
        runCatching {
            val wait = waiting(context)
            wait.deleteRecursively()
            val input = context.contentResolver.openInputStream(from) ?: throw BackupFile.NotABackup("That file could not be opened.")
            val note = input.use { BackupFile.read(it, wait, setOf(DB, WAL, PREFS)) }
            val held = File(wait, DB)
            // the version the file itself says, not the note's word for it
            val version = if (held.isFile) versionOf(held) else 0
            BackupFile.refusal(note.copy(database = version), version(), held.isFile && version > 0)?.let {
                wait.deleteRecursively()
                throw BackupFile.NotABackup(it)
            }
            note
        }
    }

    // looked at in a copy: opening a database may fold what lies beside it into it
    private fun versionOf(held: File): Int {
        val look = File(held.parentFile, "look").apply { mkdirs() }
        return try {
            held.copyTo(File(look, DB), overwrite = true)
            File(held.parentFile, WAL).takeIf { it.isFile }?.copyTo(File(look, WAL), overwrite = true)
            runCatching {
                BundledSQLiteDriver().open(File(look, DB).path).use { c -> c.prepare("PRAGMA user_version").use { it.step(); it.getLong(0).toInt() } }
            }.getOrDefault(0)
        } finally { look.deleteRecursively() }
    }

    // The backup just read is the one to use: marked, and the program starts again to take it.
    fun restart() {
        File(waiting(context), READY).writeText("1")
        Program.startAgain()
    }

    fun forget() { waiting(context).deleteRecursively() }

    companion object {
        private const val DB = "till.db"
        private const val WAL = "till.db-wal"
        private const val PREFS = "device.preferences_pb"
        private const val READY = "ready"
        private fun own(): File = File(javax.swing.filechooser.FileSystemView.getFileSystemView().defaultDirectory, "EasyPay\\Backups")
        private fun waiting(context: Context) = File(context.filesDir, "restore")
        private fun prefs(context: Context) = File(context.filesDir, "datastore/$PREFS")

        // Moves a backup that is waiting into place, before the database or
        // the settings have been opened by anything. A waiting place with no
        // mark is one that was read and then not used: it is cleared.
        fun applyWaiting(context: Context) {
            val wait = waiting(context)
            if (!wait.isDirectory) return
            runCatching {
                if (File(wait, READY).isFile && File(wait, DB).isFile) {
                    val db = context.getDatabasePath(DB)
                    db.parentFile?.mkdirs()
                    listOf("", "-wal", "-shm", "-journal").forEach { File(db.path + it).delete() }
                    File(wait, DB).copyTo(db, overwrite = true)
                    File(wait, WAL).takeIf { it.isFile }?.copyTo(File(db.path + "-wal"), overwrite = true)
                    File(wait, PREFS).takeIf { it.isFile }?.let { p -> prefs(context).let { to -> to.parentFile?.mkdirs(); p.copyTo(to, overwrite = true) } }
                }
            }
            wait.deleteRecursively()
        }
    }
}
