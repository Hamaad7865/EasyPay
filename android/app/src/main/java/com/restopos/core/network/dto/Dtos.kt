package com.restopos.core.network.dto

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

// --- Auth (Better Auth REST under NEON_AUTH_BASE_URL) ---
@Serializable
data class AuthRequest(val email: String, val password: String, val name: String = "")

@Serializable
data class AuthUser(val id: String, val email: String, val name: String = "")

@Serializable
data class SessionResponse(val session: SessionInfo? = null, val user: AuthUser? = null)

@Serializable
data class SessionInfo(val token: String = "")

@Serializable
data class TokenResponse(val token: String = "")

// { "message": "Invalid email or password", "code": "INVALID_EMAIL_OR_PASSWORD" }
@Serializable
data class AuthErrorBody(val message: String = "", val code: String = "")

// Function API errors are { "error": "..." }.
@Serializable
data class ApiErrorBody(val error: String = "")

// --- Function API (/me, /devices/register, /sync/pull, /sync/push) ---
@Serializable
data class StoreDto(val id: String, val name: String, val code: String)

// status: active | suspended. A suspended restaurant still syncs; it cannot
// register a till.
@Serializable
data class MeResponse(
    val tenantId: String,
    val tenants: List<TenantDto>,
    val stores: List<StoreDto>,
    val status: String = "active",
)

@Serializable
data class TenantDto(val id: String, val name: String)

@Serializable
data class RegisterDeviceRequest(
    val storeId: String,
    val deviceId: String,
    val name: String,
    val code: String,
    val appVersion: String? = null,
)

// POST /devices/redeem: a tablet set up with its code, no login. mustBe: the
// till a tablet filled from a backup has to be. The answer names the till
// the tablet now is, which for a replacement is the till it replaces.
@Serializable
data class RedeemRequest(
    val code: String,
    val deviceId: String,
    val tablet: String,
    val appVersion: String? = null,
    val mustBe: String? = null,
)

@Serializable
data class RedeemResponse(
    val deviceId: String,
    val tenantId: String,
    val storeId: String,
    val business: String = "",
    val name: String = "",
    val code: String = "",
    val lastReceiptSeq: Long = 0,
    val syncKey: String,
    val moved: Boolean = false,
)

// GET /health: `till` is the newest build of the till there is to install, or null.
@Serializable
data class HealthResponse(val till: TillReleaseDto? = null)

@Serializable
data class TillReleaseDto(val version: Int = 0, val name: String = "", val url: String = "")

@Serializable
data class RegisterDeviceResponse(val deviceId: String, val lastReceiptSeq: Long = 0, val syncKey: String? = null)

// The till's own key for syncing: asked for by a till that has none yet.
@Serializable
data class TillKeyRequest(val deviceId: String)

@Serializable
data class TillKeyResponse(val deviceId: String, val syncKey: String)

// --- sync/pull: { changes: { table: [rows] }, next_cursor, has_more, epochs } ---
// epochs: per-table counter the server bumps when it rewrites a table's
// history; a change means the cursor is no longer valid.
@Serializable
data class PullResponse(
    val changes: Map<String, List<JsonElement>> = emptyMap(),
    @SerialName("next_cursor") val nextCursor: Long = 0,
    @SerialName("has_more") val hasMore: Boolean = false,
    val epochs: Map<String, Long> = emptyMap(),
)

// --- sync/push: { ops: [{ op_id, type, payload }] } -> [{ op_id, status, code?, data?, replayed? }] ---
// status: applied | rejected | retry. replayed = the server had already seen this op_id.
@Serializable
data class PushRequest(val ops: List<OutboxOp>)

@Serializable
data class OutboxOp(
    @SerialName("op_id") val opId: String,
    val type: String,
    val payload: JsonElement,
    // the member of staff signed in at the till; absent on a till with no PINs
    @SerialName("employee_id") val employeeId: String? = null,
    // when the change was made here (ms): the server drops a sale made before
    // its business went live (0157), sent by a till that was off at Go live
    val at: Long? = null,
    // this tablet's clock as it sends it (ms): beside the server's, it says how
    // far this clock is off, so `at` is read on the server's clock
    val sent: Long? = null,
)

@Serializable
data class OpResult(
    @SerialName("op_id") val opId: String,
    val status: String,
    val code: String? = null,
    val data: JsonElement? = null,
    val replayed: Boolean = false,
)

@Serializable
data class CategoryRow(
    val id: String,
    @SerialName("tenant_id") val tenantId: String,
    val name: String,
    val color: String? = null,
    @SerialName("sort_order") val sortOrder: Int = 0,
    @SerialName("deleted_at") val deletedAt: String? = null,
    @SerialName("server_seq") val serverSeq: Long? = null,
)

@Serializable
data class ItemRow(
    val id: String,
    @SerialName("tenant_id") val tenantId: String,
    @SerialName("category_id") val categoryId: String? = null,
    val name: String,
    val price: Long,
    @SerialName("is_available") val isAvailable: Boolean = true,
    @SerialName("tile_color") val tileColor: String? = null,
    @SerialName("image_path") val imagePath: String? = null,
    @SerialName("deleted_at") val deletedAt: String? = null,
    @SerialName("server_seq") val serverSeq: Long? = null,
)

@Serializable
data class SimpleRow(
    val id: String,
    @SerialName("tenant_id") val tenantId: String? = null,
    val name: String? = null,
    @SerialName("deleted_at") val deletedAt: String? = null,
    @SerialName("server_seq") val serverSeq: Long? = null,
)

// --- The other branches (server 0163): asked when a screen that shows them opens, never pulled ---
// What one branch holds of a product: a figure for each line of it that is not nothing. variantId null: the product itself.
@Serializable
data class BranchLevel(@SerialName("variant_id") val variantId: String? = null, val qty: Int = 0)

@Serializable
data class BranchStock(val id: String, val name: String, val address: String? = null, val phone: String? = null, val levels: List<BranchLevel> = emptyList())

@Serializable
data class BranchStockResponse(val branches: List<BranchStock> = emptyList())

@Serializable
data class BranchRow(val id: String, val name: String, val address: String? = null, val phone: String? = null)

// received: what arrived of it, once it has; null while it is on its way
@Serializable
data class TransferLineRow(
    val id: String,
    @SerialName("item_id") val itemId: String,
    @SerialName("variant_id") val variantId: String? = null,
    val name: String = "",
    val variant: String? = null,
    val qty: Int = 0,
    val received: Int? = null,
)

@Serializable
data class TransferRow(
    val id: String,
    val number: String,
    val status: String,
    @SerialName("from_store") val fromStore: String,
    @SerialName("to_store") val toStore: String,
    @SerialName("from_name") val fromName: String = "",
    @SerialName("to_name") val toName: String = "",
    val note: String? = null,
    val at: String? = null,
    val by: String? = null,
    val lines: List<TransferLineRow> = emptyList(),
)

// What one branch asked another for. for: who needs it; from: who was asked.
@Serializable
data class StockRequestRow(
    val id: String,
    val number: String,
    val status: String,
    @SerialName("for_store") val forStore: String,
    @SerialName("from_store") val fromStore: String,
    @SerialName("for_name") val forName: String = "",
    @SerialName("from_name") val fromName: String = "",
    val note: String? = null,
    val answer: String? = null,
    val at: String? = null,
    val by: String? = null,
    val lines: List<TransferLineRow> = emptyList(),
)

@Serializable
data class TransferBoard(
    val branches: List<BranchRow> = emptyList(),
    val transfers: List<TransferRow> = emptyList(),
    val requests: List<StockRequestRow> = emptyList(),
)
