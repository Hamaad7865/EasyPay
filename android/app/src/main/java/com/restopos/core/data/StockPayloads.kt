package com.restopos.core.data

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// What the till sends for each of a shop's stock changes (server 0092), built
// in one place and from plain values, so that a test can hold each against
// the example the server's own suite sends: db/tests/fixtures/till-stock.
// Something left empty goes as "" and the server reads that as none.
// approvedBy: who gave their word, when the person at the till could not have
// done it alone; left out otherwise.
object StockPayloads {
    private fun JsonObject.approved(by: String?): JsonObject =
        if (by == null) this else JsonObject(this + ("approved_by" to kotlinx.serialization.json.JsonPrimitive(by)))

    fun supplierSave(id: String, s: SupplierForm.Supplier, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", id); put("name", s.name); put("contact", s.contact); put("phone", s.phone)
        put("email", s.email); put("address", s.address); put("note", s.note)
    }.approved(approvedBy)

    fun supplierRemove(id: String, approvedBy: String?): JsonObject = buildJsonObject { put("id", id) }.approved(approvedBy)

    // One line a product, as the server would make them anyway.
    private fun lines(of: List<DocLines.Line>) = buildJsonArray {
        DocLines.merged(of).forEach { l ->
            add(buildJsonObject { put("item_id", l.item); put("variant_id", l.variant); put("qty", l.qty); put("unit_cost", l.cost) })
        }
    }

    // po.save: a draft, new or saved again.
    fun poSave(o: OrderForm.Order, store: String, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", o.id); put("store_id", store); put("supplier_id", o.supplier.orEmpty()); put("expected_on", o.expectedOn); put("note", o.note.trim())
        put("lines", lines(o.lines))
    }.approved(approvedBy)

    // po.send, po.cancel and po.close carry the same: which order.
    fun poState(id: String, approvedBy: String?): JsonObject = buildJsonObject { put("id", id) }.approved(approvedBy)

    // count.complete: a count as the tablet kept it, with exactly its lines.
    // A moment goes as the tablet's clock says it ("2026-10-10T08:05:00Z"),
    // with how far that clock is ahead of the server's beside it; a line
    // nobody counted says so with nulls.
    fun countComplete(
        id: String, store: String, kind: String, scopeId: String?, scopeText: String?, startedAt: Long, clockAheadMs: Long,
        uncounted: String, lines: List<CountBook.Line>, approvedBy: String?,
    ): JsonObject = buildJsonObject {
        fun moment(ms: Long) = java.time.Instant.ofEpochMilli(ms).toString()
        put("id", id); put("store_id", store); put("scope_kind", kind); put("scope_id", scopeId.orEmpty()); put("scope_text", scopeText.orEmpty())
        put("started_at", moment(startedAt)); put("clock_ahead_ms", clockAheadMs); put("uncounted", uncounted)
        put("lines", buildJsonArray {
            lines.forEach { l ->
                add(buildJsonObject {
                    put("item_id", l.item); put("variant_id", l.variant)
                    val at = l.countedAt
                    if (l.counted != null && at != null) { put("counted", l.counted); put("counted_at", moment(at)) }
                    else { put("counted", kotlinx.serialization.json.JsonNull); put("counted_at", kotlinx.serialization.json.JsonNull) }
                    put("left_out", l.leftOut)
                })
            }
        })
    }.approved(approvedBy)

    // ---- stock between branches (server 0163) ----
    // One line a product, and no cost: it moves at what it cost the branch that sends it.
    private fun counted(of: List<DocLines.Line>) = buildJsonArray {
        DocLines.merged(of).forEach { l -> add(buildJsonObject { put("item_id", l.item); put("variant_id", l.variant); put("qty", l.qty) }) }
    }

    // transfer.ask: this branch asks another, and nothing moves.
    fun transferAsk(p: TransferForm.Paper, store: String, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", p.id); put("store_id", store); put("from_store_id", p.other.orEmpty()); put("note", p.note.trim())
        put("lines", counted(p.lines))
    }.approved(approvedBy)

    // transfer.send: it leaves this branch now, on its own or as the answer to a request.
    fun transferSend(p: TransferForm.Paper, store: String, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", p.id); put("store_id", store); put("to_store_id", p.other.orEmpty()); put("request_id", p.request.orEmpty()); put("note", p.note.trim())
        put("lines", counted(p.lines))
    }.approved(approvedBy)

    // transfer.receive: what arrived of each line, every line named.
    fun transferReceive(id: String, got: List<Pair<String, Int>>, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", id)
        put("lines", buildJsonArray { got.forEach { (line, qty) -> add(buildJsonObject { put("line_id", line); put("qty", qty) }) } })
    }.approved(approvedBy)

    fun transferCancel(id: String, approvedBy: String?): JsonObject = buildJsonObject { put("id", id) }.approved(approvedBy)

    // transfer.ask_close: "declined" by the branch that was asked, "cancelled" by the one that asked.
    fun transferAskClose(id: String, how: String, why: String, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", id); put("how", how); put("why", why.trim())
    }.approved(approvedBy)

    // delivery.receive. With an order the supplier is the order's, and none is sent.
    fun deliveryReceive(d: DeliveryForm.Delivery, store: String, approvedBy: String?): JsonObject = buildJsonObject {
        put("id", d.id); put("store_id", store); put("order_id", d.order.orEmpty()); put("supplier_id", if (d.order != null) "" else d.supplier.orEmpty())
        put("arrived_on", d.arrivedOn); put("invoice_no", d.invoice.trim()); put("note", d.note.trim())
        put("lines", lines(d.lines))
    }.approved(approvedBy)
}
