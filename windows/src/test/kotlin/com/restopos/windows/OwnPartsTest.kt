package com.restopos.windows

import android.net.Uri
import com.restopos.core.common.SecretStore
import com.restopos.core.data.Backup
import com.restopos.core.database.TillDatabase
import com.restopos.core.sync.SessionStore
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

// What stands on Windows itself and not on the Android till's source.
class OwnPartsTest {
    @Test fun aBackupIsTakenUpByANewComputer() = runBlocking {
        val old = Demo.till("backup-old", false)
        val business = Injector.main.get<SessionStore>().businessName()
        val file = File(old.filesDir, "Demo.easypay")
        val size = Injector.main.get<Backup>().save(Uri.fromFile(file)).getOrThrow()
        assertTrue(size > 1000 && size == file.length())
        val people = Injector.main.get<TillDatabase>().ops().settings()

        val new = Demo.till("backup-new")
        val backup = Injector.main.get<Backup>()
        assertEquals(business, backup.read(Uri.fromFile(file)).getOrThrow().business)
        File(new.filesDir, "restore/ready").writeText("1") // what restart() does before the program starts again
        val home = new.filesDir
        val fresh = File(home.parentFile, home.name + "-again").apply { mkdirs() }
        File(home, "restore").copyRecursively(File(android.content.Context(fresh).filesDir, "restore"))
        val again = android.content.Context(fresh)
        Backup.applyWaiting(again)
        assertFalse(File(again.filesDir, "restore").exists())
        val parts = TillParts.of(again)
        assertEquals(business, parts.get<SessionStore>().businessName())
        assertEquals(people, parts.get<TillDatabase>().ops().settings())
        val not = File(home, "no.easypay").apply { writeText("not a backup") }
        assertTrue(backup.read(Uri.fromFile(not)).isFailure)
    }

    @Test fun secretsAreSealedOnTheDisk() {
        val c = Demo.till("secrets")
        SecretStore(c).put("key", "a word nobody may read")
        assertEquals("a word nobody may read", SecretStore(c).get("key"))
        c.filesDir.parentFile.walk().filter { it.isFile }.forEach { assertFalse(it.name, "nobody may read" in it.readText(Charsets.ISO_8859_1)) }
        SecretStore(c).remove("key"); assertNull(SecretStore(c).get("key"))
    }

    // Windows' own print queue, with the one printer every Windows 11 has, told to write to a file.
    @Test fun aPaperGoesThroughWindowsPrintQueue() {
        val pdf = "Microsoft Print to PDF"
        assertNull(SpoolJob.start("No such printer"))
        val out = File(System.getProperty("easypay.data"), "queue-${System.nanoTime()}.pdf")
        val job = SpoolJob.start(pdf, out.path); assumeTrue("no $pdf here", job != null)
        assertNotNull(job)
        val paper = ByteArray(3000) { 'E'.code.toByte() }
        assertEquals(3000, job!!.write(paper, 0, 3000)); job.finish()
    }
}
