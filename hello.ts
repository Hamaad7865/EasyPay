import { Hono, type Context } from "hono";
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { deployed, newest, published, publishedWindows, releasesOf, stale, windowsFile, type Till, type WindowsTill } from "./till-release";
import { otherStock, push, transfersOf } from "./till-transfers";
import { pullGifts } from "./web/lib/gift-receipts";
import type { Db } from "./web/lib/stock-between";
import { redeemTillCode } from "./web/lib/till-codes";

// Till API (Neon Functions). Contract enforced:
// - JWT comes from Neon Auth (Better Auth). No custom claims.
// - After verify, employees.auth_user_id -> tenant lookup; every tenant query
//   then runs in one transaction as app_user with app.tenant_id set (asTenant).
// - tenant_id is never trusted from the payload (spec 4.2.3, 15).
// - Tenants are created by the platform admin in the web admin area. There is
//   no sign-up here: a login that is not linked to a tenant gets 403.
// - A suspended tenant keeps syncing (spec 4.4: never trap their data) but
//   cannot register devices or change its catalog.
// - A till is set up, and given its key, only under a login that may set up
//   tills (settings.device): the server takes a till's word for who did what
//   from such a login alone.
// - A till that has been set up syncs with a key of its own (migration 0063),
//   which does not lapse the way a login's session does. The key opens the
//   sync routes only (push, pull of the till's own store, crash reports); it
//   is made and checked in SQL, and only its SHA-256 is kept.

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getJwks() {
  if (!jwks) jwks = createRemoteJWKSet(new URL(process.env.NEON_AUTH_JWKS_URL!));
  return jwks;
}
function issuer(): string {
  return new URL(process.env.NEON_AUTH_BASE_URL!).origin;
}

// deviceId and storeId are set when the caller is a till with its key, not a login.
type Authed = { authUserId: string; tenantId: string; employeeId: string; status: string; deviceId?: string; storeId?: string };

async function requireAuth(req: Request): Promise<Authed> {
  const h = req.headers.get("authorization") ?? "";
  if (!h.toLowerCase().startsWith("bearer ")) throw new Response("Unauthorized", { status: 401 });
  let sub: string;
  try {
    const { payload } = await jwtVerify(h.slice(7), getJwks(), { issuer: issuer() });
    if (!payload.sub) throw new Error("no sub");
    sub = payload.sub;
  } catch {
    throw new Response("Unauthorized", { status: 401 });
  }
  // Lookup runs as owner (BYPASSRLS) — scoping happens below via SET ROLE + GUC.
  const found = await pool.query(
    `select e.id, e.tenant_id, t.status
       from employees e join tenants t on t.id = e.tenant_id
      where e.auth_user_id = $1 and e.deleted_at is null and e.is_active`,
    [sub],
  );
  if (found.rowCount !== 1) throw new Response("Forbidden: no tenant linked", { status: 403 });
  return { authUserId: sub, tenantId: found.rows[0].tenant_id, employeeId: found.rows[0].id, status: found.rows[0].status };
}

// A till's own key: "Authorization: Device <deviceId>:<key>". It stands for
// the login that set the till up, so everything sync_push decides by who is
// pushing stays as it is. A login's Bearer token is taken as before.
//   401  not this till's key, or one that was ended
//   403  the till was deactivated, or the login that set it up was switched off
// Either way the till drops the key and goes back to its login, as before
// tills had keys: whoever is signed in on it can still send its sales, and a
// till that is not deactivated is given a new key under that login.
// Said by whoever deactivated it: the business itself, in the back office
// (Point of sale, the till, Settings), or the platform admin. Either can
// reactivate it, and the back office is where the person at the tablet can.
const TILL_OFF = { error: "This till was deactivated. Reactivate it in the back office, under Point of sale." };
const LOGIN_OFF = { error: "The login that set this till up was switched off. Sign in on the till again." };
type KeyAnswer = { ok: boolean; why?: string; employee_id?: string; tenant_id?: string; store_id?: string; status?: string };

function refused(body: { error: string }): Response {
  return new Response(JSON.stringify(body), { status: 403, headers: { "content-type": "application/json" } });
}

async function requireTill(req: Request): Promise<Authed> {
  const h = req.headers.get("authorization") ?? "";
  if (!h.toLowerCase().startsWith("device ")) return requireAuth(req);
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9a-f]{64})$/i.exec(h.slice(7).trim());
  if (!m) throw new Response("Unauthorized", { status: 401 });
  let r: KeyAnswer | undefined;
  try {
    // Runs as owner, like the login lookup: no tenant is known yet.
    r = (await pool.query(`select device_login($1::uuid, $2) as r`, [m[1], m[2].toLowerCase()])).rows[0]?.r;
  } catch (err) {
    console.error("till key check failed:", (err as Error).message);
    throw new Response("Service unavailable", { status: 503 });
  }
  if (!r?.ok || !r.tenant_id || !r.employee_id) {
    if (r?.why === "till-off") throw refused(TILL_OFF);
    if (r?.why === "login-off") throw refused(LOGIN_OFF);
    throw new Response("Unauthorized", { status: 401 });
  }
  return { authUserId: "", tenantId: r.tenant_id, employeeId: r.employee_id, status: r.status ?? "active", deviceId: m[1].toLowerCase(), storeId: r.store_id };
}

// When a till was last heard from, for the back office's Point of sale page
// (migration 0064: a table no till pulls). `what` is "push" when it sent what
// it had, "pull" when it fetched, "seen" otherwise. Written only for a till
// that is known: one syncing with its own key, or one being set up. It is
// never in the way of the sync: a failure here is logged and the answer goes
// out as it was. It is awaited, because the function may be stopped as soon
// as it has answered.
async function heard(req: Request, deviceId: string | undefined, what: "push" | "pull" | "seen"): Promise<void> {
  if (!deviceId) return;
  const v = Number(req.headers.get("x-till-version") ?? "");
  try {
    await pool.query(`select device_heard($1::uuid, $2, $3::int)`, [deviceId, what, Number.isInteger(v) && v > 0 && v < 1_000_000_000 ? v : null]);
  } catch (err) {
    console.error("till activity not written:", (err as Error).message);
  }
}

// A shop's till must be build 3 or later: the first with a shop's screens. An
// older build would ring a shop's sales up as a restaurant's orders and send
// them to a kitchen that is not there. It is answered 426, as a build below
// MIN_TILL_VERSION is: the till says it must be updated, keeps selling and
// keeps its outbox, and syncs again once it is. A till that does not say its
// build is an older one still. A restaurant's till is asked nothing new, and
// a build that is new enough costs no query.
const SHOP_MIN_TILL = 3;
async function tooOldForShop(req: Request, tenantId: string): Promise<boolean> {
  const v = Number(req.headers.get("x-till-version") ?? "0");
  if (Number.isInteger(v) && v >= SHOP_MIN_TILL) return false;
  try {
    const r = await pool.query(`select business_type from tenants where id = $1::uuid`, [tenantId]);
    return r.rows[0]?.business_type === "retail";
  } catch (err) {
    // never in the way of a sync: a till that cannot be asked about is let through
    console.error("business type not read:", (err as Error).message);
    return false;
  }
}
const SHOP_TOO_OLD = { error: "This till must be updated before it can sync: this business is a shop, and this build has no shop screens.", min: SHOP_MIN_TILL };

// A Premium MRA client's till, in training or live, must be build 35 or later
// (migration 0132): the first that sends each sale to the MRA. An older build
// would sell without it. Answered as the shop's: 426, the till keeps selling
// and keeps its outbox, and syncs again once it is updated.
const MRA_MIN_TILL = 35;
async function tooOldForMra(req: Request, tenantId: string): Promise<boolean> {
  const v = Number(req.headers.get("x-till-version") ?? "0");
  if (Number.isInteger(v) && v >= MRA_MIN_TILL) return false;
  try {
    const r = await pool.query(`select mra from tenants where id = $1::uuid`, [tenantId]);
    return r.rows[0]?.mra === "training" || r.rows[0]?.mra === "live";
  } catch (err) {
    console.error("mra not read:", (err as Error).message);
    return false;
  }
}
const MRA_TOO_OLD = { error: "This till must be updated before it can sync: this business sends its sales to the MRA, and this build does not.", min: MRA_MIN_TILL };

// A business that went live from being set up with Go live (migration 0157)
// takes changes only from build 50 or later: the first that says when each
// change was made (its `at`), so that a test sale still in an older till's
// queue is dropped and not put on the live books, and the first that empties
// its test sales when told. An older till is answered as the shop's: 426, it
// keeps selling and keeps its outbox, and syncs again once it is updated.
const GO_LIVE_MIN_TILL = 50;
async function tooOldForGoLive(req: Request, tenantId: string): Promise<boolean> {
  const v = Number(req.headers.get("x-till-version") ?? "0");
  if (Number.isInteger(v) && v >= GO_LIVE_MIN_TILL) return false;
  try {
    const r = await pool.query(`select coalesce(data ? 'live', false) as live from pos_settings where tenant_id = $1::uuid`, [tenantId]);
    return r.rows[0]?.live === true;
  } catch (err) {
    console.error("go live not read:", (err as Error).message);
    return false;
  }
}
const GO_LIVE_TOO_OLD = { error: "This till must be updated before it can sync: this business has gone live, and this build would send its test sales again.", min: GO_LIVE_MIN_TILL };

const SUSPENDED = { error: "This account is suspended. Sales already made still sync; contact EasyPay to reactivate." };
function suspended(auth: Authed): boolean {
  return auth.status !== "active";
}

// A till is set up, and given its key, only under a login that may set up
// tills (settings.device: the owner's, a manager's). The server takes a
// till's word for who rang something up, and who approved it, from such a
// login alone (sync_push). A till set up under a cashier's login would have
// every approval ignored: a refund a manager approved with their PIN there
// would be refused after the money had moved. So that login is told at
// set-up which one to use, where it costs nothing yet.
const NOT_FOR_TILLS = { error: "This login cannot set up a till. Set it up with the owner's or a manager's login; staff then use their PIN." };
async function maySetUpTills(employeeId: string): Promise<boolean> {
  const r = await pool.query(`select has_perm($1, 'settings.device') as ok`, [employeeId]);
  return r.rows[0]?.ok === true;
}

// Runs fn on one pooled client with the tenant context stamped for the txn.
// Exported for db/tests/helpers.test.cjs (keep in sync with web/lib/db.ts).
export async function asTenant<T>(tenantId: string, fn: (q: (text: string, params?: unknown[]) => Promise<{ rows: T[] }>) => Promise<T[]>): Promise<T[]> {
  const client = await pool.connect();
  try {
    // One explicit transaction: SET LOCAL only lives inside a txn block, SET
    // takes no bind parameters (so the GUC goes through set_config()), and
    // a throw in fn rolls everything back. SET LOCAL ROLE needs no RESET.
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE app_user");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const q = (text: string, params?: unknown[]) => client.query(text, params);
    const out = await fn(q as never);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* already closed */ }
    throw e;
  } finally {
    client.release();
  }
}

// Runs fn in one transaction as the owner, for what is asked before there is a
// tenant to be: a till being set up with a code.
async function asOwner<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (e) {
    try { await client.query("ROLLBACK"); } catch { /* already closed */ }
    throw e;
  } finally {
    client.release();
  }
}

// How a failed sync call is answered. What the till cannot fix by trying again
// (a batch that is not a batch, a store or a login that is not there) is 400,
// and the till stops. Anything else is the database being busy, asleep or cut
// off: 503, which the till retries with a growing pause, so nothing waits in
// its outbox until the next sale.
function syncFailure(what: string, err: unknown): 400 | 503 {
  const msg = (err as Error)?.message ?? "";
  console.error(what + " failed:", msg);
  return /unknown-employee|bad-batch|unknown store|invalid input syntax/.test(msg) ? 400 : 503;
}

const app = new Hono();

// A till says which build it is (X-Till-Version: its versionCode). When
// MIN_TILL_VERSION is set and the till is older, every call is answered 426:
// the till shows "must be updated", keeps selling and keeps its outbox, and
// syncs again once it is updated. With the setting absent, or from a till
// that does not say its version, nothing changes.
// GET /health is answered whatever build asks: it is where a till learns that
// there is a newer build and where its file is, and a till too old to sync is
// the one that most needs to know.
app.use("*", async (c, next) => {
  const min = Number(process.env.MIN_TILL_VERSION ?? "0");
  const has = c.req.header("x-till-version");
  if (c.req.path !== "/health" && min > 0 && has !== undefined && Number(has) < min) {
    return c.json({ error: "This till must be updated before it can sync.", min }, 426);
  }
  await next();
});

// The newest build of the till there is to install: its versionCode, the name
// people know it by ("0.5.1"), and where its APK is. A release of the till
// publishes the three as till.json beside its APK, and the API reads the
// newest release's copy: a release is offered to tablets without a deploy.
// What a deploy was told (LATEST_TILL_VERSION, LATEST_TILL_NAME,
// TILL_APK_URL, see neon.ts) is named while that file cannot be read, and the
// newer of the two wins (till-release.ts, where each decision is tested).
// With neither there is no update to offer, and a till is told nothing. The
// APK is hosted wherever the address says: the API only passes it on.
//
// The file is read on the production branch only, unless TILL_RELEASE_URL
// says where it is ("off" for nowhere): a dev branch's tills are debug
// builds, which a release cannot be installed over. What was read is kept for
// ten minutes; a read that fails keeps what the last one found and is tried
// again after a minute. GitHub is given 2.5 seconds, so that a till asking
// here is never kept waiting on it.
const RELEASE_FILE = "https://github.com/Hamaad7865/EasyPay/releases/latest/download/till.json";
function releaseFile(): string {
  const set = (process.env.TILL_RELEASE_URL ?? "").trim();
  if (set) return set === "off" ? "" : set;
  return process.env.NEON_BRANCH === "production" ? RELEASE_FILE : "";
}
// One released file, kept as said above. Each has its own: a release with no
// till for Windows in it says nothing about the tablets' one.
function kept<T>(read: (text: string, releases: string | null) => T | null) {
  let seen: { at: number; ok: boolean; till: T | null } | null = null;
  return async (file: string): Promise<T | null> => {
    const now = Date.now();
    if (stale(now, seen)) {
      const before = seen?.till ?? null;
      // said first, so that the calls that arrive meanwhile do not all go and ask too
      seen = { at: now, ok: false, till: before };
      try {
        const res = await fetch(file, { signal: AbortSignal.timeout(2500) });
        if (res.ok) seen = { at: now, ok: true, till: read(await res.text(), releasesOf(file)) };
      } catch {
        // not reached, or too slow: what was kept stands
      }
    }
    return seen?.till ?? null;
  };
}
const releasedTill = kept(published);
const releasedWindows = kept(publishedWindows);
async function latestTill(): Promise<Till | null> {
  const file = releaseFile();
  return newest(deployed(process.env), file ? await releasedTill(file) : null);
}
// The till for Windows: windows.json, beside till.json in the same release.
// Named by a release alone, never by a deploy's settings.
async function latestWindows(): Promise<WindowsTill | null> {
  const file = releaseFile();
  const beside = file ? windowsFile(file) : null;
  return beside ? releasedWindows(beside) : null;
}

// minTill: the oldest till build still accepted (0: every build is).
// till: the newest build there is to install, or null (the till's update key asks here).
// windows: the same for the till on a Windows computer.
app.get("/health", async (c) => {
  const [till, windows] = await Promise.all([latestTill(), latestWindows()]);
  return c.json({ ok: true, branch: process.env.NEON_BRANCH ?? "unknown", build: "v2-0082", minTill: Number(process.env.MIN_TILL_VERSION ?? "0") || 0, till, windows });
});

// Tenant-scoped self check: only ever returns the caller's own rows.
app.get("/me", async (c) => {
  let auth: Authed;
  try {
    auth = await requireAuth(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  const tenants = await asTenant<{ id: string; name: string }>(auth.tenantId, (q) => q(`select id, name from tenants`).then((r) => r.rows));
  // the branches a till can be set up at with this login: the ones it works at (employee_branches, 0160)
  const stores = await asTenant<{ id: string; name: string; code: string }>(auth.tenantId, (q) =>
    q(`select id, name, code from stores where coalesce(id = any(employee_branches($1)), true) order by name`, [auth.employeeId]).then((r) => r.rows));
  return c.json({ tenantId: auth.tenantId, status: auth.status, tenants, stores });
});

// Seeds the Le Flamboyant demo catalog into the caller's tenant (Phase 1).
// Requires items.edit (checked in SQL, not by role name). Refuses if the
// tenant already has categories.
app.post("/seed-demo", async (c) => {
  let auth: Authed;
  try {
    auth = await requireAuth(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  if (suspended(auth)) return c.json(SUSPENDED, 403);
  const allowed = await pool.query(`select has_perm($1, 'items.edit') as ok`, [auth.employeeId]);
  if (!allowed.rows[0]?.ok) {
    return c.json({ error: "Forbidden" }, 403);
  }
  const seeded = await pool.query(`select seed_demo_catalog($1) as r`, [auth.tenantId]);
  return c.json(seeded.rows[0].r);
});

// What a till runs on (migration 0166): an Android tablet or a Windows computer.
// The Windows till says so. The Android builds up to 0.9.40 say nothing, so
// nothing said is Android; the first Windows build said it in its version only.
function platformOf(body: { platform?: unknown; appVersion?: unknown }): "android" | "windows" {
  return body.platform === "windows" || (body.platform === undefined && String(body.appVersion ?? "").startsWith("windows-")) ? "windows" : "android";
}

// Device registration for store/device selection (Phase 1).
// Upsert on the client-minted device id (spec 15, required). A code already
// held by ANOTHER device in the store is 409 (two tills on the default T1
// must never merge into one row and share a receipt sequence). Receipt
// sequence lives on the row so reinstalls resume (spec 5.7).
app.post("/devices/register", async (c) => {
  let auth: Authed;
  try {
    auth = await requireAuth(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  if (suspended(auth)) return c.json(SUSPENDED, 403);
  if (!(await maySetUpTills(auth.employeeId))) return c.json(NOT_FOR_TILLS, 403);
  type DeviceBody = { storeId?: string; deviceId?: string; name?: string; code?: string; appVersion?: string; platform?: string };
  const body: DeviceBody = await c.req.json<DeviceBody>().catch((): DeviceBody => ({}));
  const storeId = body.storeId ?? "";
  const name = (body.name ?? "Terminal").trim();
  const code = (body.code ?? "T1").trim().toUpperCase();
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) return c.json({ error: "storeId required" }, 400);
  if (!name || !/^[A-Z0-9]{1,12}$/.test(code)) return c.json({ error: "name and code (A-Z0-9, 1-12) required" }, 400);
  if (!body.deviceId || !/^[0-9a-f-]{36}$/i.test(body.deviceId)) {
    return c.json({ error: "deviceId required (client-minted UUID)" }, 400);
  }
  const deviceId = body.deviceId;
  try {
    if (await byCodeOnly(auth.tenantId, deviceId)) return c.json(BY_CODE, 403);
  } catch (err) {
    console.error("plan not read:", (err as Error).message);
    return c.json({ error: "register failed" }, 503);
  }
  if (await wasRemoved(deviceId)) return c.json(REMOVED, 409);
  try {
    // someone who works at some of the branches sets up tills at those (0160)
    const at = await asTenant<{ ok: boolean }>(auth.tenantId, (q) =>
      q(`select coalesce($2::uuid = any(employee_branches($1)), true) as ok`, [auth.employeeId, storeId]).then((r) => r.rows));
    if (!at[0]?.ok) return c.json({ error: "This login does not work at that branch, so it cannot set up a till there." }, 403);
    // A till that was deactivated (by its business in the back office, or by
    // the platform admin) stays deactivated: registering again must not
    // quietly bring it back. Its unsynced sales still push.
    const known = await asTenant<{ deactivated: boolean }>(auth.tenantId, (q) =>
      q(`select deleted_at is not null as deactivated from pos_devices where id = $1 and tenant_id = $2`, [deviceId, auth.tenantId]).then((r) => r.rows),
    );
    if (known[0]?.deactivated) {
      return c.json(TILL_OFF, 403);
    }
    const rows = await asTenant<{ id: string; last_receipt_seq: string }>(auth.tenantId, (q) =>
      q(
        `insert into pos_devices (id, tenant_id, store_id, name, code, app_version, platform, last_seen_at)
           values ($1, $2, $3, $4, $5, $6, $7, now())
         on conflict (id) do update
           set name = excluded.name, code = excluded.code, app_version = excluded.app_version,
             platform = excluded.platform, last_seen_at = now()
         returning id, last_receipt_seq`,
        [deviceId, auth.tenantId, storeId, name, code, body.appVersion ?? null, platformOf(body)],
      ).then((r) => r.rows),
    );
    // The till's own key for syncing, given once. Without it the till still
    // syncs with its login, as before, so a failure here is not a failed set-up.
    let syncKey: string | undefined;
    try {
      syncKey = (await pool.query(`select issue_device_key($1::uuid, $2::uuid) as k`, [auth.employeeId, rows[0].id])).rows[0]?.k;
    } catch (err) {
      console.error("key for a new till failed:", (err as Error).message);
    }
    await heard(c.req.raw, rows[0].id, "seen");
    return c.json({ deviceId: rows[0].id, lastReceiptSeq: Number(rows[0].last_receipt_seq), ...(syncKey ? { syncKey } : {}) });
  } catch (err) {
    const msg = (err as Error).message;
    console.error("register failed:", msg);
    if (msg.includes("pos_devices_tenant_id_store_id_code_key")) {
      return c.json({ error: "device code already registered in this store" }, 409);
    }
    return c.json({ error: "register failed" }, 400);
  }
});

// A business that runs on its tablet (the plan "offline") bought the till for
// one tablet, and each of its tablets is set up with a code EasyPay made for
// it (migration 0099, POST /devices/redeem below). Its login sets up no new
// tablet: with it anyone could set up as many as they liked. A tablet that is
// this business's till already is let through, to be named again.
const BY_CODE = { error: "This business's tablets are set up with a code, not with a login. Ask EasyPay for a code for this tablet." };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function byCodeOnly(tenantId: string, deviceId: string): Promise<boolean> {
  if (!UUID.test(deviceId)) return false; // refused further down, as before
  const r = await pool.query(
    `select lower(btrim(coalesce(t.plan, ''))) = 'offline'
            and not exists (select 1 from pos_devices d where d.id = $2::uuid and d.tenant_id = t.id) as only
       from tenants t where t.id = $1::uuid`,
    [tenantId, deviceId],
  );
  return r.rows[0]?.only === true;
}

// A till that EasyPay removed (migration 0104: one till taken away, or a
// client's trying cleared before it opens). The tablet that was that till
// still holds what it sold, and set up again as it is it would send all of
// it back. It is refused until its app's data is cleared: a tablet makes
// itself a new id then, and starts clean. Never in the way of a set-up for
// any other reason: if the question cannot be asked, the answer is no.
const REMOVED = {
  error:
    "This tablet was a till that EasyPay removed. Clear the EasyPay app's data on it (the tablet's Settings, Apps, EasyPay, Storage, Clear data), then set it up again.",
  why: "removed",
};
async function wasRemoved(deviceId: string): Promise<boolean> {
  if (!UUID.test(deviceId)) return false; // refused elsewhere, as before
  try {
    return (await pool.query(`select till_removed($1::uuid) as r`, [deviceId])).rows[0]?.r === true;
  } catch (err) {
    console.error("removed tills not read:", (err as Error).message);
    return false;
  }
}

// A tablet set up with its code: no login. The code says which business and
// which store; the tablet is registered as that store's next till, or, for a
// tablet that replaces another, as the till it replaces (the answer names the
// till it now is, whatever id the tablet sent). It is given the till's key as
// a login's set-up gives it, and syncs with that from then on. A code is used
// once; the tablet that used it may ask again if the answer never reached it.
//   404  not a code of ours
//   409  used by another tablet, taken back, or the tablet was replaced; or not the
//        code of the till a backup is of (mustBe: what a tablet filled from one sends);
//        or the tablet was a till that was removed, and still holds that till's sales;
//        or the code is for a Windows till and an Android one asks, or the other way round
//   403  the business is suspended, or the till was deactivated
// The code is never written to the log.
type Redeemed = { ok: boolean; why?: string; platform?: string; tenant_id?: string; business?: string; store_id?: string; device_id?: string; key?: string; last_receipt_seq?: string | number; name?: string; code?: string; moved?: boolean };
app.post("/devices/redeem", async (c) => {
  type CodeBody = { code?: string; deviceId?: string; tablet?: string; name?: string; appVersion?: string; mustBe?: string; platform?: string };
  const body: CodeBody = await c.req.json<CodeBody>().catch((): CodeBody => ({}));
  const code = String(body.code ?? "").slice(0, 64);
  const deviceId = String(body.deviceId ?? "");
  const tablet = String(body.tablet ?? "").trim();
  if (!UUID.test(deviceId)) return c.json({ error: "deviceId required (client-minted UUID)" }, 400);
  if (!tablet || tablet.length > 80) return c.json({ error: "tablet required" }, 400);
  // a tablet filled from a backup says which till it has to be (migration 0100)
  const mustBe = body.mustBe === undefined || body.mustBe === null ? null : String(body.mustBe);
  if (mustBe !== null && !UUID.test(mustBe)) return c.json({ error: "mustBe is a till's id" }, 400);
  // before the code is looked at, so that it stays unused
  if (await wasRemoved(deviceId)) return c.json(REMOVED, 409);
  let r: Redeemed | undefined;
  try {
    r = await asOwner((db) => redeemTillCode(db, {
      code, device: deviceId, tablet, must: mustBe, platform: platformOf(body),
      name: typeof body.name === "string" ? body.name : null, app: typeof body.appVersion === "string" ? body.appVersion : null,
    }));
  } catch (err) {
    console.error("code not checked:", (err as Error).message);
    return c.json({ error: "The code could not be checked just now. Try again in a moment." }, 503);
  }
  if (!r?.ok || !r.device_id || !r.key) {
    const why = r?.why ?? "bad-code";
    if (why === "used") return c.json({ error: "This code has already set up another tablet. One code sets up one tablet: ask EasyPay for a code for this one.", why }, 409);
    if (why === "ended") return c.json({ error: "This code is no longer good: it was taken back, or its tablet was replaced. Ask EasyPay for a new one.", why }, 409);
    if (why === "suspended") return c.json({ error: "This account is suspended. Contact EasyPay to reactivate.", why }, 403);
    if (why === "till-off") return c.json({ error: "The till this code is for was deactivated. Contact EasyPay.", why }, 403);
    if (why === "no-owner") return c.json({ error: "This business has no owner login, so its tablets cannot be set up yet. Contact EasyPay.", why }, 409);
    if (why === "other-till") return c.json({ error: "This code is not this till's. Ask EasyPay for the code made for this till's tablet.", why }, 409);
    if (why === "wrong-platform") {
      return c.json({
        error: r?.platform === "windows"
          ? "This code is for a Windows till, and this is an Android one. Ask EasyPay for a code for an Android till."
          : "This code is for an Android till, and this is a Windows one. Ask EasyPay for a code for a Windows till.",
        why,
      }, 409);
    }
    if (why === "bad-device") return c.json({ error: "This tablet could not be set up as a new till. Contact EasyPay.", why }, 409);
    return c.json({ error: "That is not a code EasyPay gave. Check it and type it again.", why: "bad-code" }, 404);
  }
  await heard(c.req.raw, r.device_id, "seen");
  return c.json({
    deviceId: r.device_id, tenantId: r.tenant_id, storeId: r.store_id, business: r.business ?? "", name: r.name ?? "", code: r.code ?? "",
    lastReceiptSeq: Number(r.last_receipt_seq ?? 0), syncKey: r.key, moved: r.moved === true,
  });
});

// A key for a till that was set up before tills had keys, or whose key was
// ended: asked for with a login, once. It replaces the key the till had.
// A suspended restaurant's till is given one too: its sales must still sync.
// The key stands for the login that asked, so it is given only to one that
// may set up tills: a cashier's login signed in on a till would otherwise
// replace the till's key with one in its own name. Without a key that till
// goes on syncing with its login, as before tills had keys.
app.post("/devices/key", async (c) => {
  let auth: Authed;
  try {
    auth = await requireAuth(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  if (!(await maySetUpTills(auth.employeeId))) return c.json(NOT_FOR_TILLS, 403);
  const body: { deviceId?: string } = await c.req.json<{ deviceId?: string }>().catch((): { deviceId?: string } => ({}));
  const deviceId = body.deviceId ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(deviceId)) return c.json({ error: "deviceId required" }, 400);
  try {
    const k = await pool.query(`select issue_device_key($1::uuid, $2::uuid) as k`, [auth.employeeId, deviceId]);
    await heard(c.req.raw, deviceId, "seen");
    return c.json({ deviceId, syncKey: k.rows[0].k });
  } catch (err) {
    const msg = (err as Error).message;
    if (msg.includes("bad-device")) return c.json({ error: "This till is not registered here, or was deactivated." }, 404);
    console.error("key failed:", msg);
    return c.json({ error: "the key could not be made" }, 503);
  }
});

// The tablet is being signed out: its key ends with it. Asked by the till
// with the key itself, or by a login for a till of its own restaurant. That
// login is one that may set up tills, as for a key given (POST above): with
// any other, a cashier could stop every till of the business syncing by its
// key. The till's own sign-out asks with its key, and is never refused here.
const NOT_TO_END = { error: "This login cannot end a till's key. Sign out on the till, or use the owner's or a manager's login." };
app.delete("/devices/key", async (c) => {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  let deviceId = auth.deviceId;
  if (!deviceId) {
    if (!(await maySetUpTills(auth.employeeId))) return c.json(NOT_TO_END, 403);
    const asked = c.req.query("deviceId") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(asked)) return c.json({ error: "deviceId required" }, 400);
    const mine = await pool.query(`select 1 from pos_devices where id = $1::uuid and tenant_id = $2::uuid`, [asked, auth.tenantId]).catch(() => ({ rowCount: 0 }));
    if (mine.rowCount !== 1) return c.json({ error: "This till is not registered here." }, 404);
    deviceId = asked;
  }
  try {
    const out = await pool.query(`select revoke_device_key($1::uuid) as r`, [deviceId]);
    return c.json({ ended: out.rows[0].r === true });
  } catch (err) {
    console.error("ending a key failed:", (err as Error).message);
    return c.json({ error: "the key could not be ended" }, 503);
  }
});

// Whose till is this, and may its tables order? Asked by the relay that
// carries a guest's order from the code on their table to the restaurant's
// till (cloudflare/relay, order.easypaypos.com), once each time a till
// connects to it, with the key the till itself gave it. So the relay keeps no
// secret of its own, a till that was deactivated is turned away there as it
// is here (403, as on the sync routes), and Premium and the back office's
// switch are this service's word, not the tablet's. A login is not taken:
// only a till has a store. The answer is guest_pass's (migration 0093):
// { store: the store's public id, ordering: true or false }.
app.get("/guest/pass", async (c) => {
  if (!(c.req.header("authorization") ?? "").toLowerCase().startsWith("device ")) return c.json({ error: "a till asks with its own key" }, 401);
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  const storeId = auth.storeId;
  if (!storeId) return c.json({ error: "a till asks with its own key" }, 401);
  try {
    const out = await asTenant<{ r: { store: string; ordering: boolean } | null }>(auth.tenantId, (q) =>
      q(`select guest_pass($1::uuid) as r`, [storeId]).then((r) => r.rows),
    );
    const pass = out[0]?.r;
    if (!pass) return c.json({ error: "this till's store is not known" }, 403);
    return c.json({ store: pass.store, ordering: pass.ordering === true });
  } catch (err) {
    console.error("guest pass failed:", (err as Error).message);
    return c.json({ error: "the pass could not be given" }, 503);
  }
});

// Push contract for the Android outbox worker (spec 5.4). The employee comes
// from the JWT lookup, never the body. Per-op results always 200; only
// batch-level failures (bad shape, unknown employee) are 4xx.
app.post("/sync/push", async (c) => {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  if (await tooOldForShop(c.req.raw, auth.tenantId)) return c.json(SHOP_TOO_OLD, 426);
  if (await tooOldForMra(c.req.raw, auth.tenantId)) return c.json(MRA_TOO_OLD, 426);
  if (await tooOldForGoLive(c.req.raw, auth.tenantId)) return c.json(GO_LIVE_TOO_OLD, 426);
  const body: { ops?: unknown } = await c.req.json<{ ops?: unknown }>().catch((): { ops?: unknown } => ({}));
  if (!Array.isArray(body.ops) || body.ops.length < 1 || body.ops.length > 200) {
    return c.json({ error: "ops must be an array of 1..200" }, 400);
  }
  try {
    const ops = body.ops;
    // sync_push does what a till sent; stock between branches and gift receipts are done by till-transfers.ts, in the same transaction
    const out = await asTenant<{ r: unknown }>(auth.tenantId, async (q) => [{ r: await push({ query: q }, auth.tenantId, auth.employeeId, ops) }]);
    await heard(c.req.raw, auth.deviceId, "push");
    return c.json(out[0].r);
  } catch (err) {
    return c.json({ error: "push failed" }, syncFailure("push", err));
  }
});

// Pull contract for the Android worker and back office (spec 5.5).
app.get("/sync/pull", async (c) => {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  if (await tooOldForShop(c.req.raw, auth.tenantId)) return c.json(SHOP_TOO_OLD, 426);
  if (await tooOldForMra(c.req.raw, auth.tenantId)) return c.json(MRA_TOO_OLD, 426);
  if (await tooOldForGoLive(c.req.raw, auth.tenantId)) return c.json(GO_LIVE_TOO_OLD, 426);
  const storeId = c.req.query("storeId") ?? "";
  const cursor = Number(c.req.query("cursor") ?? "0");
  const limit = Number(c.req.query("limit") ?? "200");
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) return c.json({ error: "storeId required" }, 400);
  // a till with its key pulls the store it was set up in, and no other
  if (auth.storeId && auth.storeId.toLowerCase() !== storeId.toLowerCase()) return c.json({ error: "a till pulls its own store" }, 400);
  if (!Number.isInteger(cursor) || cursor < 0 || !Number.isInteger(limit)) return c.json({ error: "cursor and limit must be whole numbers" }, 400);
  try {
    // sync_pull gathers what changed; a shop's gift receipts are added to it (web/lib/gift-receipts.ts)
    const out = await asTenant<{ r: unknown }>(auth.tenantId, async (q) => {
      const r = await q(`select sync_pull($1::uuid, $2::bigint, $3::int) as r`, [storeId, cursor, limit]);
      return [{ r: await pullGifts({ query: q }, (r.rows[0] as { r: Parameters<typeof pullGifts>[1] }).r, cursor, limit) }];
    });
    await heard(c.req.raw, auth.deviceId, "pull");
    return c.json(out[0].r);
  } catch (err) {
    return c.json({ error: "pull failed" }, syncFailure("pull", err));
  }
});

// What a till asks of the other branches (till-transfers.ts), when a screen that shows it opens; none of it is pulled.
//   /stock/branches?storeId&item   what each other branch holds of a product: how many, never what it cost
//   /transfers?storeId             what is on its way to this branch or from it, and what is asked, with their lines
// A till with its key asks for the store it was set up in, a login for a branch it works at. Changing any of it goes
// through /sync/push (transfer.send, transfer.receive, transfer.cancel, transfer.ask, transfer.ask_close).
async function forBranch(c: Context, what: string, read: (db: Db, storeId: string) => Promise<unknown>): Promise<Response> {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  const storeId = c.req.query("storeId") ?? "";
  if (!UUID.test(storeId)) return c.json({ error: "storeId required" }, 400);
  if (auth.storeId && auth.storeId.toLowerCase() !== storeId.toLowerCase()) return c.json({ error: "a till asks for its own store" }, 400);
  try {
    const out = await asTenant<{ ok: boolean; r: unknown }>(auth.tenantId, async (q) => {
      const may = (await q(`select exists (select 1 from stores where id = $1::uuid and deleted_at is null) and ($3::boolean or coalesce($1::uuid = any(employee_branches($2::uuid)), true)) as ok`, [storeId, auth.employeeId, !!auth.storeId])).rows[0] as { ok: boolean };
      return may.ok ? [{ ok: true, r: await read({ query: q }, storeId) }] : [{ ok: false, r: null }];
    });
    // not a 403: to a till that means its key was ended, and it would drop it
    if (!out[0].ok) return c.json({ error: "not a branch you work at" }, 400);
    return c.json(out[0].r as Record<string, unknown>);
  } catch (err) {
    return c.json({ error: `${what} could not be read` }, syncFailure(what, err));
  }
}

app.get("/stock/branches", (c) => {
  const item = c.req.query("item") ?? "";
  if (!UUID.test(item)) return c.json({ error: "item required" }, 400);
  return forBranch(c, "the other branches' stock", (db, store) => otherStock(db, store, item));
});

app.get("/transfers", (c) => forBranch(c, "the transfers", transfersOf));

// A picture of a product or of a variant (migration 0143), fetched once by a
// till whose pull named it in items.picture_id or item_variants.picture_id:
// the business's own only, as its role. A picture is never changed (a new one
// gets a new id), so the till keeps it for good.
app.get("/pictures/:id", async (c) => {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  const id = c.req.param("id");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return c.json({ error: "no such picture" }, 404);
  try {
    const out = await asTenant<{ jpeg: Buffer }>(auth.tenantId, (q) =>
      q(`select jpeg from pictures where id = $1`, [id]).then((r) => r.rows),
    );
    if (!out[0]) return c.json({ error: "no such picture" }, 404);
    return new Response(new Uint8Array(out[0].jpeg), {
      headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" },
    });
  } catch (err) {
    return c.json({ error: "the picture could not be read" }, syncFailure("picture", err));
  }
});

// What a till wrote down when it stopped unexpectedly, sent the next time it
// runs: where in the program, which version, which tablet. At most ten at a
// time, each cut to size by report_crashes; the same report twice is kept once.
app.post("/crash", async (c) => {
  let auth: Authed;
  try {
    auth = await requireTill(c.req.raw);
  } catch (res) {
    return res as Response;
  }
  const body: { reports?: unknown } = await c.req.json<{ reports?: unknown }>().catch((): { reports?: unknown } => ({}));
  if (!Array.isArray(body.reports) || body.reports.length < 1) return c.json({ error: "reports must be a list" }, 400);
  const reports = body.reports.slice(0, 10);
  try {
    const out = await asTenant<{ n: number }>(auth.tenantId, (q) =>
      q(`select report_crashes($1::uuid, $2::jsonb) as n`, [auth.employeeId, JSON.stringify(reports)]).then((r) => r.rows),
    );
    await heard(c.req.raw, auth.deviceId, "seen");
    return c.json({ kept: out[0].n });
  } catch (err) {
    return c.json({ error: "the reports could not be kept" }, syncFailure("crash", err));
  }
});

export default app;
