package com.restopos.windows

import androidx.lifecycle.ViewModel
import androidx.room.withTransaction
import androidx.room.clearAllTables
import com.restopos.core.database.TillDatabase
import com.restopos.core.database.SettingsEntity
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class InjectorTest {
    private fun classes(): List<Class<*>> {
        val root = File(TillParts::class.java.protectionDomain.codeSource.location.toURI())
        return root.walkTopDown().filter { it.extension == "class" }
            .map { it.relativeTo(root).invariantSeparatorsPath.removeSuffix(".class").replace('/', '.') }
            .filter { it.startsWith("com.restopos.") }
            .map { Class.forName(it, false, javaClass.classLoader) }.toList()
    }

    // every screen's model can be put together, so no screen stops the till as it opens
    @Test fun `every model is made`() {
        Demo.till("injector", restaurant = false)
        val models = classes().filter { ViewModel::class.java.isAssignableFrom(it) && !java.lang.reflect.Modifier.isAbstract(it.modifiers) }
        assertTrue("only ${models.size} models found", models.size > 40)
        val not = models.mapNotNull { m -> runCatching { Injector.main.make(m as Class<Any>) }.exceptionOrNull()?.let { "${m.simpleName}: $it" } }
        assertEquals("", not.joinToString("\n"))
    }

    @Test fun `every worker is made`() {
        val context = Demo.till("workers", restaurant = false)
        val workers = classes().filter { androidx.work.CoroutineWorker::class.java.isAssignableFrom(it) }
        assertTrue("only ${workers.size} workers found", workers.size >= 3)
        val not = workers.mapNotNull { w -> runCatching { Injector.main.make(w as Class<Any>, context, androidx.work.WorkerParameters(androidx.work.Data(emptyMap()))) }.exceptionOrNull()?.let { "${w.simpleName}: $it" } }
        assertEquals("", not.joinToString("\n"))
    }

    // money is written all together or not at all
    @Test fun `a transaction that fails leaves nothing, one within another too`() = runBlocking {
        Demo.till("transaction", restaurant = false)
        val db = Injector.main.get<TillDatabase>()
        val was = db.ops().settings()
        runCatching {
            db.withTransaction {
                db.ops().upsertSettings(SettingsEntity("other", "{}"))
                db.withTransaction { db.outbox(); db.ops().upsertSettings(SettingsEntity("other2", "{}")) }
                error("stopped")
            }
        }
        assertEquals(was, db.ops().settings())
        // many at once wait for each other and all are kept
        coroutineScope { (1..40).map { n -> async(kotlinx.coroutines.Dispatchers.IO) { db.withTransaction { val h = db.ops().settings(); db.ops().upsertSettings(SettingsEntity("d0000000-0000-4000-8000-000000000001", h!!)); n } } }.awaitAll() }
        assertEquals(was, db.ops().settings())
        db.clearAllTables()
        assertNull(db.ops().settings())
    }
}
