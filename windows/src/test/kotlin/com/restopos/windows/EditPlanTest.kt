package com.restopos.windows

// The floor plan changed on a till linked to the cloud: what is saved goes to
// the server at once and is on the till when its next pull has brought it back.

import com.restopos.core.database.TillDatabase
import com.restopos.core.network.AuthClient
import com.restopos.core.sync.SessionStore
import com.restopos.windows.Walk.openTheDay
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetSocketAddress

// A server that takes a plan and sends it back with the next pull, as the real one does. Nothing else of it is real.
private class PlanServer {
    val saves = java.util.concurrent.CopyOnWriteArrayList<JsonObject>()
    private val rows = java.util.concurrent.CopyOnWriteArrayList<JsonObject>()
    private val http = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        createContext("/sync/push") { x -> answer(x, push(Json.parseToJsonElement(String(x.requestBody.readBytes())).jsonObject)) }
        createContext("/sync/pull") { x ->
            val from = Regex("cursor=(\\d+)").find(x.requestURI.query)!!.groupValues[1].toInt()
            val now = rows.toList()
            answer(x, """{"changes":{"tables":${JsonArray(now.drop(from))}},"next_cursor":${now.size},"has_more":false}""")
        }
        executor = java.util.concurrent.Executors.newCachedThreadPool { r -> Thread(r).apply { isDaemon = true } }
        start()
    }
    val address = "http://127.0.0.1:${http.address.port}"
    private fun push(body: JsonObject): String = body["ops"]!!.jsonArray.map { it.jsonObject }.joinToString(",", "[", "]") { op ->
        val p = op["payload"]!!.jsonObject
        if (op["type"]!!.jsonPrimitive.content == "floor.save") {
            saves += p
            val at = mapOf("store_id" to p["store_id"]!!, "area" to p["area"]!!)
            p["tables"]!!.jsonArray.forEach { rows += JsonObject(it.jsonObject + at) }
            p["removed"]!!.jsonArray.forEach { rows += JsonObject(at + mapOf("id" to it, "deleted_at" to JsonPrimitive("2026-12-29T00:00:00Z"))) }
        }
        """{"op_id":${op["op_id"]},"status":"applied"}"""
    }
    private fun answer(x: HttpExchange, text: String) {
        val b = text.toByteArray()
        x.responseHeaders.add("Content-Type", "application/json"); x.sendResponseHeaders(200, b.size.toLong()); x.responseBody.use { it.write(b) }
    }
}

class EditPlanTest {
    private fun tables(parts: Injector) = runBlocking { parts.get<TillDatabase>().tables().tablesNow(parts.get<SessionStore>().storeId()!!) }

    @Test fun linked() {
        val server = PlanServer()
        val till = Demo.till("plan", true, plan = "premium", server = server.address) { p -> p.get<AuthClient>().saveTillKey(p.get<SessionStore>().deviceId()!!, "key") }
        val parts = Injector.main
        Hand.at(till, "edit-plan") {
            openTheDay(); val was = tables(parts).first { it.name == "2" }
            shot("tables"); tap("Edit plan"); until("Add table"); shot("editor")
            val at = place("2"); drag(at.x, at.y, 60f, 90f); shot("dragged")
            tap("Save plan"); until("Saved"); shot("saved")
            val sent = server.saves.single()["tables"]!!.jsonArray.map { it.jsonObject }.first { it["id"]!!.jsonPrimitive.content == was.id }
            assertTrue("the table was not moved: $sent", sent["x"]!!.jsonPrimitive.content.toInt() > was.x && sent["y"]!!.jsonPrimitive.content.toInt() > was.y)
            // the till's own table has moved by the time it says so
            assertEquals(sent["x"]!!.jsonPrimitive.content.toInt(), tables(parts).first { it.id == was.id }.x)

            // one added, saved, then taken off again: the second save has to name it
            val before = tables(parts).map { it.id }.toSet()
            tap("Add table"); wait(400); shot("add"); tap("Add the table"); wait(400); shot("added")
            tap("Save plan"); until("Saved")
            val added = tables(parts).map { it.id }.toSet() - before
            assertEquals(1, added.size)
            tap("Remove table"); wait(300); tap("Save plan"); until("Saved")
            assertEquals(added.toList(), server.saves.last()["removed"]!!.jsonArray.map { it.jsonPrimitive.content })
            assertEquals(before, tables(parts).map { it.id }.toSet())
        }
    }

    @Test fun noConnection() = Hand.at(Demo.till("plan-off", true, plan = "premium"), "edit-plan-off") {
        openTheDay(); tap("Edit plan"); val at = place("2"); drag(at.x, at.y, 60f, 90f)
        tap("Save plan"); until("needs a connection"); shot("refused"); until("Save plan")
    }
}
