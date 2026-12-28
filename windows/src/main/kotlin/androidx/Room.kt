package androidx.room

import androidx.sqlite.db.SupportSQLiteDatabase

// Everything in the block is written together or not at all, and what is asked
// of the database inside it (or inside a block within it) is part of the same
// transaction: Room keeps to the one connection for as long as the block runs.
suspend fun <R> RoomDatabase.withTransaction(block: suspend () -> R): R = useWriterConnection { it.immediateTransaction { block() } }

// Every row of every table, at once. Room's own is Android's only.
suspend fun RoomDatabase.clearAllTables() {
    useWriterConnection { c ->
        c.immediateTransaction {
            val tables = c.usePrepared("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('room_master_table', 'android_metadata')") { q ->
                buildList { while (q.step()) add(q.getText(0)) }
            }
            usePrepared("PRAGMA defer_foreign_keys = TRUE") { it.step() }
            tables.forEach { t -> usePrepared("DELETE FROM `$t`") { it.step() } }
        }
    }
    invalidationTracker.refreshAsync()
}
