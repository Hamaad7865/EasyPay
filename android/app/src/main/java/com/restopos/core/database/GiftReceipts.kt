package com.restopos.core.database

import androidx.room.Dao
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query

// A gift receipt that was printed (server 0167): here, or at another till of
// the shop and sent by the server. lines: what is on it and what has come
// back of it, as the server keeps it (GiftReceipts.read).
@Entity(tableName = "gift_receipts", indices = [Index("code"), Index("receipt_id")])
data class GiftReceiptEntity(
    @PrimaryKey val id: String,
    val tenant_id: String,
    val store_id: String,
    val device_id: String,
    val code: String,
    val receipt_id: String,
    val valid_to: String, // yyyy-mm-dd, the last day
    val lines: String,
    val status: String = "open", // open | used | void
    val void_reason: String? = null,
    val printed_by: String? = null,
    val printed_at: Long = System.currentTimeMillis(),
    val server_seq: Long? = null,
)

@Dao
interface GiftReceiptDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(rows: List<GiftReceiptEntity>)

    @Query("SELECT * FROM gift_receipts WHERE code = :code LIMIT 1")
    suspend fun byCode(code: String): GiftReceiptEntity?

    @Query("SELECT * FROM gift_receipts WHERE id = :id")
    suspend fun slip(id: String): GiftReceiptEntity?

    // whether a product was on promotion (0110) when it was sold at this price
    @Query("SELECT COUNT(*) FROM promotions WHERE item_id = :item AND variant_id = :variant AND applied_at <= :soldAt AND original_price > :price")
    suspend fun promoted(item: String, variant: String, soldAt: Long, price: Long): Int
}
