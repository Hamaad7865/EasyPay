package com.restopos.core.data

import com.restopos.core.network.dto.BranchLevel
import com.restopos.core.network.dto.BranchStock
import com.restopos.core.network.dto.StockRequestRow
import com.restopos.core.network.dto.TransferBoard
import com.restopos.core.network.dto.TransferLineRow
import com.restopos.core.network.dto.TransferRow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Stock between branches on the till (server 0163): what is written, what is
// sent, what a refusal reads as, and what waits for someone in this shop.
class TransferFormTest {
    private val lines = listOf(DocLines.Line("item-1", "", 3000, 0), DocLines.Line("item-2", "variant-1", 1000, 0))
    private val ask = TransferForm.Paper("request-1", TransferForm.Kind.Ask, "store-2", " For Saturday ", lines)
    private fun line(id: String, item: String, variant: String?, qty: Int) = TransferLineRow(id, item, variant, "Shirt", variant?.let { "Black / 42" }, qty)
    private val request = StockRequestRow("request-1", "R-0001", "open", "store-2", "store-1", "Annex", "Main", lines = listOf(line("a", "item-1", null, 3000), line("b", "item-2", "variant-1", 1000), line("c", "item-3", null, 2000)))
    private val transfer = TransferRow("transfer-1", "T-0001", "sent", "store-2", "store-1", lines = listOf(line("line-1", "item-1", null, 2000), line("line-2", "item-2", "variant-1", 1000)))

    @Test fun `a paper needs the other branch and something on it`() {
        assertEquals("Pick the branch to ask.", TransferForm.problem(ask.copy(other = null)))
        assertEquals("Pick the branch it goes to.", TransferForm.problem(ask.copy(kind = TransferForm.Kind.Send, other = null)))
        assertEquals("Add at least one product.", TransferForm.problem(ask.copy(lines = emptyList())))
        assertNull(TransferForm.problem(ask))
    }

    @Test fun `a request is answered with what was asked, as far as this shop has it`() {
        val here = mapOf(("item-1" to "") to 2000, ("item-2" to "variant-1") to 9000, ("item-3" to "") to -1000)
        val p = TransferForm.answer("transfer-1", request) { i, v -> here[i to v] ?: 0 }
        assertEquals(TransferForm.Paper("transfer-1", TransferForm.Kind.Send, "store-2", "", listOf(DocLines.Line("item-1", "", 2000, 0), DocLines.Line("item-2", "variant-1", 1000, 0)), "request-1", "R-0001"), p)
        assertTrue(TransferForm.short(p.lines) { i, v -> here[i to v] ?: 0 }.isEmpty())
    }

    @Test fun `a line that asks for more than is here is found, its taps added up`() {
        val twice = lines + DocLines.Line("item-1", "", 1000, 0)
        assertEquals(listOf("item-1"), TransferForm.short(twice) { i, _ -> if (i == "item-1") 3000 else 5000 }.map { it.item })
        assertTrue(TransferForm.short(lines) { _, _ -> 3000 }.isEmpty())
    }

    @Test fun `all of a transfer arrived until someone says less`() {
        assertEquals(listOf("line-1" to 2000, "line-2" to 1000), TransferForm.got(transfer, emptyMap()))
        assertTrue(TransferForm.missing(transfer, emptyMap()).isEmpty())
        assertEquals(listOf("line-1" to 1500, "line-2" to 1000), TransferForm.got(transfer, mapOf("line-1" to 1500)))
        assertEquals(listOf(transfer.lines[0] to 500), TransferForm.missing(transfer, mapOf("line-1" to 1500)))
        // never more than was sent, whatever was typed
        assertEquals(listOf("line-1" to 2000, "line-2" to 0), TransferForm.got(transfer, mapOf("line-1" to 9000, "line-2" to -5)))
    }

    @Test fun `the board is read from this shop's side`() {
        val sentAway = transfer.copy(id = "t2", fromStore = "store-1", toStore = "store-2")
        val done = transfer.copy(id = "t3", status = "received")
        val ours = request.copy(id = "r2", forStore = "store-1", fromStore = "store-2")
        val b = TransferBoard(transfers = listOf(transfer, sentAway, done), requests = listOf(request, ours, request.copy(id = "r3", status = "declined")))
        assertEquals(listOf("transfer-1"), TransferForm.coming(b, "store-1").map { it.id })
        assertEquals(listOf("t2"), TransferForm.going(b, "store-1").map { it.id })
        assertEquals(listOf("request-1"), TransferForm.askedOfUs(b, "store-1").map { it.id })
        assertEquals(listOf("r2"), TransferForm.askedByUs(b, "store-1").map { it.id })
        assertEquals(2, TransferForm.waiting(b, "store-1"))
        assertEquals(0, TransferForm.waiting(null, "store-1"))
        assertEquals(0, TransferForm.waiting(b, null))
    }

    @Test fun `who has it, most first, and only who has some`() {
        val branches = listOf(
            BranchStock("s2", "Curepipe", phone = " ", levels = listOf(BranchLevel("v1", 3000), BranchLevel("v2", 9000))),
            BranchStock("s3", "Rose Hill", phone = "465 0000", levels = listOf(BranchLevel("v1", 5000))),
            BranchStock("s4", "Quatre Bornes", levels = listOf(BranchLevel("v1", -1000))),
            BranchStock("s5", "Vacoas"),
        )
        assertEquals(listOf("Rose Hill" to 5000, "Curepipe" to 3000), TransferForm.who(branches, "v1").map { it.name to it.qty })
        assertEquals(listOf("465 0000", null), TransferForm.who(branches, "v1").map { it.phone })
        assertTrue(TransferForm.who(branches, "").isEmpty())
        // a product with no variants is the line that names none
        assertEquals(listOf("Vacoas"), TransferForm.who(listOf(BranchStock("s5", "Vacoas", levels = listOf(BranchLevel(null, 1000)))), "").map { it.name })
    }

    @Test fun `each refusal has its own sentence`() {
        val codes = listOf(
            "not-enough-stock", "same-branch", "unknown-store", "other-branch", "no-lines", "bad-quantity", "unknown-transfer", "not-on-its-way",
            "unknown-request", "request-closed", "request-other-branch", "forbidden", "conflict", "unknown-op", "unknown-item", "not-counted", "pick-variant", "unknown-line",
        )
        val said = codes.map { TransferForm.refused(it) }
        assertEquals(said.size, said.toSet().size)
        assertTrue(said.none { it.contains("refused it") })
        assertEquals("The server refused it.", TransferForm.refused(null))
        assertEquals("The server refused it (something-new).", TransferForm.refused("something-new"))
    }

    @Test fun `what is sent is the example the server was tested with`() {
        val send = TransferForm.Paper("transfer-1", TransferForm.Kind.Send, "store-2", "With the driver", listOf(DocLines.Line("item-1", "", 2000, 0), DocLines.Line("item-2", "variant-1", 1000, 0)), "request-1", "R-0001")
        val built = mapOf(
            "transfer-ask" to ("transfer.ask" to StockPayloads.transferAsk(ask, "store-1", null)),
            "transfer-ask-close" to ("transfer.ask_close" to StockPayloads.transferAskClose("request-1", "declined", "We need it ourselves ", null)),
            "transfer-send" to ("transfer.send" to StockPayloads.transferSend(send, "store-1", null)),
            "transfer-receive" to ("transfer.receive" to StockPayloads.transferReceive("transfer-1", TransferForm.got(transfer, mapOf("line-1" to 1500)), null)),
            "transfer-cancel" to ("transfer.cancel" to StockPayloads.transferCancel("transfer-1", null)),
        )
        built.forEach { (name, it) ->
            assertEquals(name, StockFixtures.type(name), it.first)
            assertEquals(name, StockFixtures.payload(name), it.second)
        }
        val with = StockPayloads.transferCancel("transfer-1", "emp-manager")
        assertEquals("\"emp-manager\"", with["approved_by"].toString())
        assertEquals(StockFixtures.payload("transfer-cancel"), JsonObject(with - "approved_by"))
    }

    @Test fun `the server's answer is read, with what it may leave out`() {
        val json = Json { ignoreUnknownKeys = true }
        val b = json.decodeFromString<TransferBoard>(
            """{"branches":[{"id":"s1","name":"Main","address":null,"phone":null}],"transfers":[{"id":"t1","number":"T-0001","status":"sent","from_store":"s2","to_store":"s1","from_name":"Annex","to_name":"Main","note":null,"at":"2026-12-24T08:05:00.1+00:00","by":null,"closed_at":null,"lines":[{"id":"l1","item_id":"i1","variant_id":null,"name":"Mug","variant":null,"qty":2000,"received":null}]}],"requests":[]}""",
        )
        assertEquals("Mug", TransferForm.name(b.transfers[0].lines[0]))
        assertEquals(1, TransferForm.waiting(b, "s1"))
    }
}
