package androidx.sqlite.db

import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.execSQL

// The database as the Android till's migrations speak to it.
interface SupportSQLiteDatabase {
    fun execSQL(sql: String)
    fun execSQL(sql: String, args: Array<out Any?>)
    fun query(sql: String): Cursor
}

class OverConnection(private val on: SQLiteConnection) : SupportSQLiteDatabase {
    override fun execSQL(sql: String) = on.execSQL(sql)
    override fun execSQL(sql: String, args: Array<out Any?>) { on.prepare(sql).use { s -> bind(s, args); s.step() } }
    override fun query(sql: String): Cursor = Cursor(on.prepare(sql))
    private fun bind(s: SQLiteStatement, args: Array<out Any?>) = args.forEachIndexed { i, a ->
        when (a) {
            null -> s.bindNull(i + 1)
            is Long -> s.bindLong(i + 1, a)
            is Int -> s.bindLong(i + 1, a.toLong())
            is Double -> s.bindDouble(i + 1, a)
            is ByteArray -> s.bindBlob(i + 1, a)
            else -> s.bindText(i + 1, a.toString())
        }
    }
}

class Cursor(private val s: SQLiteStatement) : AutoCloseable {
    fun moveToNext() = s.step()
    fun moveToFirst() = s.step()
    fun getString(i: Int): String = s.getText(i)
    fun getLong(i: Int) = s.getLong(i)
    fun getInt(i: Int) = s.getLong(i).toInt()
    fun isNull(i: Int) = s.isNull(i)
    override fun close() = s.close()
}
