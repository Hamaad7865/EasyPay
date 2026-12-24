package com.restopos.core.data

import com.restopos.core.network.dto.BranchStock
import com.restopos.core.network.dto.StockRequestRow
import com.restopos.core.network.dto.TransferBoard
import com.restopos.core.network.dto.TransferLineRow
import com.restopos.core.network.dto.TransferRow

// Stock between branches as the till writes it: a request to another branch,
// or a transfer to one. The id is made when it is begun, so that sending it
// twice after a lost answer is one paper (server 0163). A line's cost is not
// known here and not sent: DocLines keeps it as nothing.
object TransferForm {
    enum class Kind { Ask, Send }

    // other: the branch that is asked, or that it goes to. request: the request it answers, whose branch is then fixed.
    data class Paper(
        val id: String, val kind: Kind, val other: String? = null, val note: String = "",
        val lines: List<DocLines.Line> = emptyList(), val request: String? = null, val requestNumber: String? = null,
    )

    // Why it cannot go yet, or null.
    fun problem(p: Paper): String? = when {
        p.other == null -> if (p.kind == Kind.Ask) "Pick the branch to ask." else "Pick the branch it goes to."
        p.lines.none { it.qty > 0 } -> "Add at least one product."
        else -> null
    }

    // The lines that ask for more than this shop holds: a transfer of them would be refused.
    // held: what is here of a product's line, in thousandths.
    fun short(lines: List<DocLines.Line>, held: (String, String) -> Int): List<DocLines.Line> =
        DocLines.merged(lines).filter { it.qty > held(it.item, it.variant) }

    // The transfer that answers a request: what was asked for, or what there is of it when that is less.
    // A line there is nothing of is left off.
    fun answer(id: String, r: StockRequestRow, held: (String, String) -> Int): Paper = Paper(
        id, Kind.Send, r.forStore, request = r.id, requestNumber = r.number,
        lines = r.lines.mapNotNull { l ->
            val variant = l.variantId.orEmpty()
            val qty = minOf(l.qty, held(l.itemId, variant).coerceAtLeast(0))
            if (qty <= 0) null else DocLines.Line(l.itemId, variant, qty, 0)
        },
    )

    // ---- receiving ----
    // What arrived of each line, by the line's id: all of it until someone says otherwise, never more than was sent.
    fun got(t: TransferRow, typed: Map<String, Int>): List<Pair<String, Int>> = t.lines.map { it.id to (typed[it.id] ?: it.qty).coerceIn(0, it.qty) }
    // The lines that came short, with how much of each is missing.
    fun missing(t: TransferRow, typed: Map<String, Int>): List<Pair<TransferLineRow, Int>> =
        got(t, typed).zip(t.lines).mapNotNull { (g, l) -> (l.qty - g.second).takeIf { it > 0 }?.let { l to it } }

    // ---- what is on the board, for the branch the till is in ----
    fun coming(b: TransferBoard, store: String) = b.transfers.filter { it.status == "sent" && it.toStore == store }
    fun going(b: TransferBoard, store: String) = b.transfers.filter { it.status == "sent" && it.fromStore == store }
    fun askedOfUs(b: TransferBoard, store: String) = b.requests.filter { it.status == "open" && it.fromStore == store }
    fun askedByUs(b: TransferBoard, store: String) = b.requests.filter { it.status == "open" && it.forStore == store }
    // what waits for someone in this shop: a box to receive, or a branch to answer
    fun waiting(b: TransferBoard?, store: String?): Int = if (b == null || store == null) 0 else coming(b, store).size + askedOfUs(b, store).size

    fun name(l: TransferLineRow): String = if (l.variant.isNullOrBlank()) l.name else "${l.name}, ${l.variant}"

    // ---- Stock check ----
    class Has(val id: String, val name: String, val phone: String?, val qty: Int)
    // Who has some of one line, most first. variant "": the product itself.
    fun who(branches: List<BranchStock>, variant: String): List<Has> =
        branches.mapNotNull { b ->
            val qty = b.levels.filter { it.variantId.orEmpty() == variant }.sumOf { it.qty }
            if (qty > 0) Has(b.id, b.name, b.phone?.takeIf { it.isNotBlank() }, qty) else null
        }.sortedByDescending { it.qty }

    // The server's refusal of any of these, in words.
    fun refused(code: String?): String = lineRefused(code) ?: when (code) {
        "not-enough-stock" -> "There is not that much here to send. Check the quantities: another till may have just sold some."
        "same-branch" -> "Pick another branch: that is this one."
        "unknown-store" -> "One of the two branches is no longer there. Pick another."
        "other-branch" -> "You do not work at that branch, so this is not yours to do."
        "no-lines" -> "There is nothing on it. Add at least one product."
        "bad-quantity" -> "A quantity is not possible: nothing below zero, and no more arrived than was sent."
        "unknown-transfer" -> "That transfer is no longer there."
        "not-on-its-way" -> "That transfer was already received or called back."
        "unknown-request" -> "That request is no longer there."
        "request-closed" -> "That request was already answered or taken back."
        "request-other-branch" -> "That request is between two other branches."
        "forbidden" -> "You are not allowed to do this. Ask a manager."
        "conflict" -> "That did not work. Close this and try again."
        "unknown-op" -> "The server has to be updated before stock can be moved between branches from a till."
        null -> "The server refused it."
        else -> "The server refused it ($code)."
    }
}
