package com.restopos.core.data

import com.restopos.core.database.KdsTicketEntity
import com.restopos.core.database.TicketEntity

// One send of a table's order or a quick sale, followed from the kitchen to
// the guest: in the kitchen until its ticket is bumped, ready until someone
// says it was served. A table's drinks and its mains are two sends, and each
// is ready in its own time. A takeaway or delivery is not followed this way:
// it is one order with a place on the board of its own (tickets.stage).
data class Send(
    val kds: KdsTicketEntity,
    val ticket: TicketEntity,
    val kind: String, // dine | counter | tab
    val typeName: String,
    val lines: List<LineInfo>,
    val waiter: String?,
    val table: String?, // where it goes now, also when the table was moved after it was sent
) {
    // "Table 5", or the number a quick sale's customer was given
    val name: String get() = table?.let { com.restopos.core.common.tableLabel(it) } ?: kds.label
    val id: String get() = kds.id
    val ready: Boolean get() = kds.bumped_at != null
    val paid: Boolean get() = lines.isNotEmpty() && lines.all { it.line.paid }
}

object OrderTrack {
    private const val HOUR = 3_600_000L
    // an order still open is followed for the length of a service
    const val OPEN_FOR = 12 * HOUR
    // One already paid that nobody marked: a kitchen that only prints never
    // says it is done, and its sales must not fill the board all day.
    const val PAID_FOR = HOUR

    // a takeaway or delivery has a place of its own on the board (tickets.stage)
    fun ownStage(kind: String): Boolean = kind == "takeaway" || kind == "delivery"

    // Whether a send is still to be followed.
    fun follows(status: String, sentAt: Long, readyAt: Long?, servedAt: Long?, now: Long): Boolean = when {
        servedAt != null || status == "cancelled" -> false
        status == "open" -> now - sentAt < OPEN_FOR
        else -> now - (readyAt ?: sentAt) < PAID_FOR
    }

    // What the till says when the kitchen has finished. A table is brought
    // its food; anything else is handed over.
    fun says(kind: String, label: String): String =
        if (kind == "dine") "$label: food is ready" else "$label is ready to hand over"
}
