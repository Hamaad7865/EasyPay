package com.restopos.core.database

import androidx.sqlite.db.SupportSQLiteDatabase
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// What an update does to a till's database on its way to this build. A column
// the pull brings that an older build did not keep (a branch's phone, Room 36;
// its address, 35) arrives only if the till asks the server for everything
// again: its cursor is past the rows that had it. So a till coming from 35 or
// 36 starts its pull again from the beginning (bug sweep 2026-10-27, 3).
class MigrationsTest {
    // the statements the migrations from `from` on give the database, in order
    private fun said(from: Int): List<String> {
        val out = ArrayList<String>()
        val db = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SupportSQLiteDatabase::class.java)) { _, m, args ->
            if (m.name == "execSQL") out.add(args[0] as String) else error("a migration asked the database for ${m.name}")
            null
        } as SupportSQLiteDatabase
        Migrations.ALL.filter { it.startVersion >= from }.forEach { it.migrate(db) }
        return out
    }

    @Test fun the_steps_follow_one_another_with_no_gap() {
        Migrations.ALL.forEachIndexed { i, m ->
            assertEquals(i + 1, m.startVersion)
            assertEquals(i + 2, m.endVersion)
        }
    }

    @Test fun a_till_on_35_or_36_pulls_every_branch_again() {
        for (from in listOf(35, 36)) {
            val run = said(from)
            val reset = run.indexOfLast { it == "UPDATE `sync_state` SET `cursor` = 0" }
            val phone = run.indexOfFirst { it.contains("ADD COLUMN `phone`") }
            assertTrue("from $from: $run", reset >= 0 && reset > phone)
        }
    }

    // a sub category already put under its parent before this build is pulled again, its parent named (0145)
    @Test fun a_till_on_38_pulls_the_categories_again_with_their_parents() {
        val run = said(38)
        val reset = run.indexOfLast { it == "UPDATE `sync_state` SET `cursor` = 0" }
        val parent = run.indexOfFirst { it == "ALTER TABLE `categories` ADD COLUMN `parent_id` TEXT" }
        assertTrue("$run", parent >= 0 && reset > parent)
    }

    // what the kitchen finished before the update is not shown as waiting to be served
    @Test fun a_till_on_39_starts_with_nothing_waiting_to_be_served() {
        assertEquals(listOf("ALTER TABLE `kds_tickets` ADD COLUMN `served_at` INTEGER", "UPDATE `kds_tickets` SET `served_at` = `bumped_at`"), said(39).take(2))
    }

    // the gift receipts other tills printed before this one updated are pulled (0167)
    @Test fun a_till_on_40_keeps_gift_receipts_and_asks_for_those_already_printed() {
        val run = said(40)
        assertTrue("$run", run.first().startsWith("CREATE TABLE IF NOT EXISTS `gift_receipts`"))
        assertEquals("UPDATE `sync_state` SET `cursor` = 0", run.last())
    }
}
