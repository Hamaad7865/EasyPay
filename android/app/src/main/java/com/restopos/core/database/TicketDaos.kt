package com.restopos.core.database

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

data class LineWithMods(
    val line: TicketLineEntity,
    val mods: String,
)

@Dao
interface TicketDao {
    @Query("SELECT * FROM tickets WHERE id = :id")
    suspend fun ticket(id: String): TicketEntity?

    @Query("SELECT * FROM tickets WHERE store_id = :store AND status = 'open' AND deleted_at IS NULL ORDER BY updated_at DESC")
    fun openTickets(store: String): Flow<List<TicketEntity>>

    // the numbers the store's open orders are called by (CustomerNumber.held)
    @Query("SELECT order_no FROM tickets WHERE store_id = :store AND status = 'open' AND deleted_at IS NULL AND order_no IS NOT NULL")
    suspend fun openOrderNumbers(store: String): List<String>

    @Query("SELECT * FROM ticket_lines WHERE ticket_id = :ticket AND voided_at IS NULL AND deleted_at IS NULL ORDER BY rowid")
    fun lines(ticket: String): Flow<List<TicketLineEntity>>

    @Query("SELECT group_concat(CASE WHEN qty > 1 THEN qty || ' × ' || name_snapshot ELSE name_snapshot END, ' · ') FROM ticket_line_modifiers WHERE line_id = :line")
    suspend fun modText(line: String): String?

    @Upsert
    suspend fun upsertTicket(t: TicketEntity)

    @Upsert
    suspend fun upsertLines(rows: List<TicketLineEntity>)

    @Upsert
    suspend fun upsertLineMods(rows: List<TicketLineModEntity>)

    @Query("UPDATE ticket_lines SET qty = :qty WHERE id = :id")
    suspend fun setQty(id: String, qty: Int)

    @Query("UPDATE ticket_lines SET voided_at = :at, void_reason = :reason WHERE id = :id")
    suspend fun voidLine(id: String, at: String, reason: String)

    @Query("UPDATE tickets SET status = :status WHERE id = :id")
    suspend fun setStatus(id: String, status: String)

    @Query("SELECT * FROM tickets WHERE id = :id AND status = 'open'")
    suspend fun openTicket(id: String): TicketEntity?

    // the order a table has open, newest first if (wrongly) there are several
    @Query("SELECT * FROM tickets WHERE table_id = :table AND status = 'open' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1")
    suspend fun openTicketForTable(table: String): TicketEntity?

    @Query("SELECT COALESCE(SUM(price), 0) FROM ticket_line_modifiers WHERE line_id = :line")
    suspend fun modSum(line: String): Long

    @Query("UPDATE ticket_lines SET paid = 1 WHERE id IN (:ids)")
    suspend fun markPaid(ids: List<String>)

    // the kitchen has these lines on paper
    @Query("UPDATE ticket_lines SET sent_to_kitchen_at = :at WHERE id IN (:ids)")
    suspend fun markSent(ids: List<String>, at: String)

    @Query("SELECT * FROM ticket_lines WHERE id = :id")
    suspend fun line(id: String): TicketLineEntity?

    // every line of an order, voided ones too
    @Query("SELECT * FROM ticket_lines WHERE ticket_id = :ticket AND deleted_at IS NULL ORDER BY rowid")
    suspend fun allLines(ticket: String): List<TicketLineEntity>

    // a line's add-ons as a receipt or a kitchen ticket prints them: "3 x Sausage"
    @Query("SELECT CASE WHEN qty > 1 THEN qty || ' x ' || name_snapshot ELSE name_snapshot END FROM ticket_line_modifiers WHERE line_id = :line")
    suspend fun modNames(line: String): List<String>

    @Query("SELECT * FROM ticket_line_modifiers WHERE line_id = :line")
    suspend fun lineMods(line: String): List<TicketLineModEntity>

    // which check of a split check the line is on
    @Query("UPDATE ticket_lines SET check_no = :check WHERE id = :id")
    suspend fun setCheck(id: String, check: Int)

    // the highest seat anything on an order is for
    @Query("SELECT MAX(seat) FROM ticket_lines WHERE ticket_id = :ticket AND voided_at IS NULL")
    suspend fun maxSeat(ticket: String): Int?

    // Everything on one order goes onto another: onto its first check, the
    // seats numbered on by :after (one that would pass 99 goes back to the
    // table). What was voided stays where it was. The server does the same (0062).
    @Query(
        """UPDATE ticket_lines SET ticket_id = :into, check_no = 1,
           seat = CASE WHEN seat IS NULL OR seat + :after > 99 THEN NULL ELSE seat + :after END
           WHERE ticket_id = :from AND voided_at IS NULL""",
    )
    suspend fun moveLines(from: String, into: String, after: Int)

    // Open orders that still have something to pay. They live on this tablet
    // only (the pull does not bring tickets back), so sign-out checks this.
    @Query(
        """SELECT COUNT(DISTINCT t.id) FROM tickets t JOIN ticket_lines l ON l.ticket_id = t.id
           WHERE t.status = 'open' AND t.deleted_at IS NULL
           AND l.voided_at IS NULL AND l.deleted_at IS NULL AND l.paid = 0""",
    )
    suspend fun unpaidOrderCount(): Long

    // The same orders, oldest first, each with what is still to pay on it
    // (its lines and their add-ons, before any discount): what a refusal to
    // close the day names, so the one to pay or void can be found.
    @Query(
        """SELECT t.id, t.order_no, t.name, t.table_id, t.dining_option_id,
           SUM((l.unit_price * l.qty + 500) / 1000 + (SELECT COALESCE(SUM(m.price), 0) FROM ticket_line_modifiers m WHERE m.line_id = l.id)) AS due
           FROM tickets t JOIN ticket_lines l ON l.ticket_id = t.id
           WHERE t.status = 'open' AND t.deleted_at IS NULL
           AND l.voided_at IS NULL AND l.deleted_at IS NULL AND l.paid = 0
           GROUP BY t.id ORDER BY t.id""",
    )
    suspend fun unpaidOrders(): List<UnpaidOrderRow>
}

data class UnpaidOrderRow(
    val id: String,
    val order_no: String?,
    val name: String?,
    val table_id: String?,
    val dining_option_id: String?,
    val due: Long,
)

// A receipt in the day's list, with the order it paid (ReceiptDao.ofDay).
data class DayReceipt(
    @androidx.room.Embedded val receipt: ReceiptEntity,
    val order_no: String?,
    val table_id: String?,
    val order_name: String?,
    val dining_id: String?,
    val opened_by: String?,
    val order_customer: String?,
    val back: Long,
    val refunds: Int,
)

@Dao
interface ReceiptDao {
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertReceipt(r: ReceiptEntity)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertPayments(rows: List<ReceiptPaymentEntity>)

    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertLines(rows: List<ReceiptLineEntity>)

    @Query("SELECT * FROM receipts WHERE store_id = :store AND deleted_at IS NULL ORDER BY device_time DESC LIMIT :limit")
    fun receipts(store: String, limit: Int = 100): Flow<List<ReceiptEntity>>

    // The receipts list: newest first, found by number. device: only that
    // till's (a restaurant's tablet lists its own); null: every till's.
    @Query(
        """SELECT * FROM receipts WHERE store_id = :store AND deleted_at IS NULL
           AND (:device IS NULL OR device_id = :device)
           AND (:q = '' OR number LIKE '%' || :q || '%')
           ORDER BY device_time DESC LIMIT :limit""",
    )
    fun find(store: String, device: String?, q: String, limit: Int = 200): Flow<List<ReceiptEntity>>

    // A restaurant's receipts of one of its days (ReceiptDay.window), newest
    // first and every one of them: each sale with its order, and how much of
    // it was given back in how many refunds. An order that is not on this
    // tablet (a receipt that came back from the server) leaves its part null.
    @Query(
        """SELECT r.*, t.order_no AS order_no, t.table_id AS table_id, t.name AS order_name, t.dining_option_id AS dining_id, t.opened_by AS opened_by,
                  t.customer_id AS order_customer, COALESCE(b.total, 0) AS back, COALESCE(b.n, 0) AS refunds
           FROM receipts r LEFT JOIN tickets t ON t.id = r.ticket_id
           LEFT JOIN (SELECT refund_of, SUM(total) AS total, COUNT(*) AS n FROM receipts
                      WHERE type = 'refund' AND deleted_at IS NULL AND refund_of IS NOT NULL AND device_time > :from GROUP BY refund_of) b ON b.refund_of = r.id
           WHERE r.store_id = :store AND r.device_id = :device AND r.type = 'sale' AND r.deleted_at IS NULL
             AND r.device_time > :from AND r.device_time <= :to
           ORDER BY r.device_time DESC, r.rowid DESC""",
    )
    fun ofDay(store: String, device: String, from: Long, to: Long): Flow<List<DayReceipt>>

    // What was given back in a period, whichever day its sale was: it left the drawer then.
    @Query("SELECT COALESCE(SUM(total), 0) FROM receipts WHERE device_id = :device AND type = 'refund' AND deleted_at IS NULL AND device_time > :from AND device_time <= :to")
    fun givenBack(device: String, from: Long, to: Long): Flow<Long>

    @Query("SELECT * FROM receipts WHERE refund_of = :id AND deleted_at IS NULL ORDER BY device_time")
    suspend fun refundsOf(id: String): List<ReceiptEntity>

    // The bills an order was paid in, first to last: more than one when it was split.
    @Query("SELECT id FROM receipts WHERE ticket_id = :ticket AND type = 'sale' AND deleted_at IS NULL ORDER BY device_time, rowid")
    suspend fun billsOf(ticket: String): List<String>

    // The receipt this till issued last, a sale's or a refund's: what "Reprint
    // last receipt" prints. An exchange writes its refund and then its sale
    // in one go: the sale, written second, is the last.
    @Query(
        """SELECT * FROM receipts WHERE store_id = :store AND device_id = :device AND deleted_at IS NULL
           ORDER BY device_time DESC, rowid DESC LIMIT 1""",
    )
    suspend fun last(store: String, device: String): ReceiptEntity?

    // The receipt that carries this number, whichever till of the shop issued
    // it: what a scan of a receipt's barcode looks for. A scanner may send
    // capitals for small letters, so case is not minded.
    @Query(
        """SELECT * FROM receipts WHERE store_id = :store AND deleted_at IS NULL AND number = :number COLLATE NOCASE
           ORDER BY device_time DESC LIMIT 1""",
    )
    suspend fun byNumber(store: String, number: String): ReceiptEntity?

    // ---- receipts that came from the server ----
    @Upsert suspend fun upsertPulled(r: ReceiptEntity)
    @Upsert suspend fun upsertPulledLines(rows: List<ReceiptLineEntity>)
    @Upsert suspend fun upsertPulledPayments(rows: List<ReceiptPaymentEntity>)
    @Upsert suspend fun upsertLineTaxes(rows: List<ReceiptLineTaxEntity>)
    @Upsert suspend fun upsertLineMods(rows: List<ReceiptLineModEntity>)

    @Query("SELECT * FROM receipt_lines WHERE id = :id")
    suspend fun line(id: String): ReceiptLineEntity?

    @Query("SELECT * FROM receipt_line_taxes WHERE receipt_line_id = :line")
    suspend fun taxesOf(line: String): List<ReceiptLineTaxEntity>

    @Query("SELECT COALESCE(SUM(price), 0) FROM receipt_line_mods WHERE receipt_line_id = :line")
    suspend fun modsOf(line: String): Long

    @Query("SELECT * FROM receipt_payments WHERE receipt_id = :receipt")
    suspend fun payments(receipt: String): List<ReceiptPaymentEntity>

    @Query("SELECT * FROM receipt_lines WHERE receipt_id = :receipt ORDER BY rowid")
    suspend fun lines(receipt: String): List<ReceiptLineEntity>

    @Query("SELECT COALESCE(SUM(total), 0) FROM receipts WHERE ticket_id = :ticket AND type = 'sale'")
    suspend fun paidForTicket(ticket: String): Long
}

@Dao
interface OutboxDao {
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun enqueue(op: OutboxEntity)

    // In the order the changes were written, not by the time on each: the
    // tablet's clock can be put back while changes wait (a time correction
    // after a day offline), and a payment must never go up before the item
    // it pays for.
    @Query("SELECT * FROM outbox WHERE state = 'pending' ORDER BY rowid LIMIT :limit")
    suspend fun pending(limit: Int = 50): List<OutboxEntity>

    @Query("DELETE FROM outbox WHERE op_id = :id")
    suspend fun remove(id: String)

    @Query("UPDATE outbox SET state = 'dead', last_error = :err WHERE op_id = :id")
    suspend fun dead(id: String, err: String)

    // A refused change sent again (core/sync/Refused): changed in place, so it
    // keeps its row and its place in the queue.
    @Query("UPDATE outbox SET op_id = :newId, state = 'pending', last_error = NULL, attempts = :attempts WHERE op_id = :id AND state = 'dead'")
    suspend fun revive(id: String, newId: String, attempts: Int): Int

    @Query("SELECT COUNT(*) FROM outbox WHERE state = 'pending'")
    suspend fun pendingCount(): Long

    @Query("SELECT COUNT(*) FROM outbox WHERE state = 'pending'")
    fun pendingCountFlow(): Flow<Long>

    // How many changes of these kinds are still waiting to go up. A linked
    // till never queues a change it asks the server about, so one of those
    // found here was kept while the tablet worked on its own.
    @Query("SELECT COUNT(*) FROM outbox WHERE state = 'pending' AND type IN (:types)")
    suspend fun pendingOf(types: List<String>): Long

    // What those changes sent, oldest first (OwnSettings.written).
    @Query("SELECT payload FROM outbox WHERE state = 'pending' AND type = :type ORDER BY created_at")
    suspend fun pendingPayloads(type: String): List<String>

    // 'dead' = the server refused it (spec 5.4 dead-letter)
    @Query("SELECT COUNT(*) FROM outbox WHERE state = 'dead'")
    suspend fun deadCount(): Long

    @Query("SELECT COUNT(*) FROM outbox WHERE state = 'dead'")
    fun deadCountFlow(): Flow<Long>

    @Query("SELECT * FROM outbox WHERE state = 'dead' ORDER BY created_at DESC")
    fun deadFlow(): Flow<List<OutboxEntity>>
}
