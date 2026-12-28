package com.restopos.windows

import androidx.room.migration.Migration
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.db.SupportSQLiteDatabase

// The Android till's migrations, run over Windows's SQLite (edits/migrations.edit names this in place of Room's).
abstract class TillMigration(from: Int, to: Int) : Migration(from, to) {
    abstract fun migrate(db: SupportSQLiteDatabase)
    override fun migrate(connection: SQLiteConnection) = migrate(androidx.sqlite.db.OverConnection(connection))
}
