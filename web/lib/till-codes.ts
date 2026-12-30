// What a till runs on (0166), and the codes that set one up: an Android tablet or a Windows computer. The rules are
// here and the database is asked in plain SQL; the codes themselves are made and used by the functions of 0099 and
// 0100, which this calls as they are.
//
// /admin (its stores and its codes) and the till API (hello.ts, POST /devices/redeem) share this file, so it imports
// types only. Every function runs as the owner, inside its caller's transaction.
import type { Db } from "./stock-between";
import type { TillPlatform } from "./till-platform";

const refuse = (code: string): never => {
  throw new Error(code);
};

// What a store's tills run on: where its next code starts from. Its tills and the codes already made stay as they are.
export async function setStorePlatform(c: Db, admin: string, store: string, platform: TillPlatform): Promise<void> {
  await c.query(`select platform.require_admin($1)`, [admin]);
  const s = (await c.query(`select tenant_id, name, till_platform from stores where id = $1 and deleted_at is null for update`, [store])).rows[0] ?? refuse("unknown-store");
  if (s.till_platform === platform) return;
  await c.query(`select set_config('app.tenant_id', $1::uuid::text, true)`, [s.tenant_id]);
  await c.query(`update stores set till_platform = $2 where id = $1`, [store, platform]);
  await c.query(
    `insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
     values ($1, 'store.platform', $2, jsonb_build_object('store_id', $3::uuid, 'name', $4::text, 'from', $5::text, 'to', $6::text))`,
    [admin, s.tenant_id, store, s.name, s.till_platform, platform],
  );
}

export type TillCode = { id: string; code: string };
const codeFor = async (c: Db, made: TillCode, platform: TillPlatform): Promise<TillCode> => {
  await c.query(`update tablet_codes set platform = $2 where id = $1`, [made.id, platform]);
  return made;
};

// A code for a new till of a store.
export const newTillCode = async (c: Db, admin: string, store: string, platform: TillPlatform): Promise<TillCode> =>
  codeFor(c, (await c.query(`select platform.tablet_code_add($1, $2) as r`, [admin, store])).rows[0].r, platform);

// A code for what replaces a till. The till stays what it is until the code is used.
export const replaceTillCode = async (c: Db, admin: string, device: string, platform: TillPlatform): Promise<TillCode> =>
  codeFor(c, (await c.query(`select platform.tablet_code_move($1, $2) as r`, [admin, device])).rows[0].r, platform);

export type Asking = { code: string; device: string; tablet: string; name: string | null; app: string | null; must: string | null; platform: TillPlatform };

// A till set up with its code. One for the other kind is refused 'wrong-platform' and the code stays unused; what else
// is wrong with a code (used, ended, not one of ours) is redeem_tablet_code's to say, and is said first.
export async function redeemTillCode(c: Db, a: Asking): Promise<any> {
  // held to the end, as redeem_tablet_code holds it: two tills typing the same code take their turn
  const made = (
    await c.query(
      `select platform, ended_at is null and (used_at is null or tablet is not distinct from $2) as good
         from tablet_codes where code_hash = digest(tablet_code_plain($1), 'sha256') for update`,
      [a.code, a.tablet],
    )
  ).rows[0];
  if (made?.good && made.platform !== a.platform) return { ok: false, why: "wrong-platform", platform: made.platform };
  const r = (await c.query(`select redeem_tablet_code($1, $2::uuid, $3, $4, $5, $6::uuid) as r`, [a.code, a.device, a.tablet, a.name, a.app, a.must])).rows[0]?.r;
  if (r?.ok) await c.query(`update pos_devices set platform = $2 where id = $1 and platform <> $2`, [r.device_id, a.platform]);
  return r;
}
