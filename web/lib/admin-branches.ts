import { PLACE_STORES } from "./store-lines";
import { setStorePlatform } from "./till-codes";
import type { Db } from "./stock-between";
import type { TillPlatform } from "./till-platform";

// What /admin does about a client's branches. EasyPay's own work on a client's account, so it runs as the owner
// (withOwner, lib/db.ts), inside the caller's transaction. A store and a login are made by platform.add_store and
// platform.add_login, which check who asks and write it in platform.audit; what is refused is a code that adminMessage
// says in words.

const refuse = (code: string): never => {
  throw new Error(code);
};
export const MOST_STORES = 100;

// One store, and what its tills run on (0166).
export async function addStore(c: Db, admin: string, tenant: string, s: { name: string; code: string }, platform: TillPlatform = "android"): Promise<string> {
  const id = (await c.query(`select platform.add_store($1, $2, $3, $4) as id`, [admin, tenant, s.name, s.code])).rows[0].id as string;
  await setStorePlatform(c, admin, id, platform);
  return id;
}

// Many stores at once, all of them or none, with their addresses and phones. One that is refused says which line it is
// on: bad-line:3:store-code-taken.
export async function addStores(c: Db, admin: string, tenant: string, stores: { name: string; code: string; address?: string; phone?: string }[], platform: TillPlatform = "android"): Promise<number> {
  await c.query(`select platform.require_admin($1)`, [admin]);
  if (stores.length === 0) refuse("no-stores");
  if (stores.length > MOST_STORES) refuse("too-many-stores");
  const made: string[] = [];
  for (const [n, s] of stores.entries()) {
    try {
      made.push(await addStore(c, admin, tenant, s, platform));
    } catch (e) {
      // P0001: what add_store itself refuses. Anything else is not about the line.
      if ((e as { code?: string }).code === "P0001") refuse(`bad-line:${n + 1}:${(e as Error).message}`);
      throw e;
    }
  }
  // every list of branches is in the order they were made, and these were all made at one instant: a microsecond each
  // keeps them in the order they were typed
  await c.query(`update stores s set created_at = s.created_at + x.n * interval '1 microsecond' from unnest($2::uuid[]) with ordinality as x(id, n) where s.tenant_id = $1 and s.id = x.id`, [tenant, made]);
  if (stores.some((s) => s.address || s.phone)) {
    await c.query(PLACE_STORES, [tenant, JSON.stringify(stores.map(({ code, address = "", phone = "" }) => ({ code: code.trim().toUpperCase(), address, phone })))]);
  }
  return made.length;
}

// Where a login works: these stores, or every one when none is named.
export async function setLoginBranches(c: Db, admin: string, tenant: string, employee: string, stores: string[]): Promise<void> {
  await c.query(`select platform.require_admin($1), set_config('app.tenant_id', $2::uuid::text, true)`, [admin, tenant]);
  const login = await c.query(`select 1 from employees where tenant_id = $1 and id = $2 and auth_user_id is not null and deleted_at is null`, [tenant, employee]);
  if (!login.rows.length) refuse("unknown-login");
  const at = stores.length ? stores : (await c.query(`select id from stores where tenant_id = $1 and deleted_at is null`, [tenant])).rows.map((s) => s.id as string);
  await c.query(`select employee_set_stores($1, $2, $3::uuid[])`, [tenant, employee, at]);
  await c.query(
    `insert into platform.audit (admin_auth_user_id, action, tenant_id, detail) values ($1, 'login.branches', $2, jsonb_build_object('employee_id', $3::uuid, 'stores', to_jsonb($4::uuid[])))`,
    [admin, tenant, employee, stores],
  );
}

// A new login of the client's, at one store or, with none named, at every one. One transaction: there is never a login
// that sees more than it should.
export async function addLogin(c: Db, admin: string, tenant: string, l: { name: string; role: string; userId: string; store?: string | null }): Promise<string> {
  const id = (await c.query(`select platform.add_login($1, $2, $3, $4, $5) as id`, [admin, tenant, l.name, l.role, l.userId])).rows[0].id as string;
  if (l.store) await setLoginBranches(c, admin, tenant, id, [l.store]);
  return id;
}
