import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import type { PoolClient } from "pg";
import { isLimited, requirePerm, tenantContext, type TenantContext } from "@/lib/tenant";
import { branchRefusal, readTenant, withTenant } from "@/lib/db";
import { hashPin, isPin } from "@/lib/pin";
import { UUID } from "@/lib/action";
import { notOffered } from "@/lib/perms";
import { branches, everyBranchOf, pickedOf } from "@/lib/branch";
import { BranchPicker } from "../branch-picker";
import { someOf } from "../stock/per-branch";
import { Submit } from "../busy";

type Staff = {
  id: string;
  name: string;
  role: string | null;
  has_pin: boolean;
  has_login: boolean;
  is_active: boolean;
  role_id: string | null;
  // the branches they work at; none is every branch, as the tills read it (Staff.kt)
  stores: string[];
  // the branches their login is limited to, null for every branch (employee_branches, 0160)
  at: string[] | null;
  // this person may be changed by whoever is looking
  mine: boolean;
};

// Who a change may be made to, and which role may be given: someone who works at some of the branches changes those
// who work inside them, and never gives, or gets at the PIN of, more than they hold themselves. The database keeps the
// branches and the owner's role too (employee_guard, 0160). A right this kind of business is never offered counts for
// nothing: a new shop's Cashier holds a restaurant's right to split a bill. $1 the account, $2 who is asking.
const mayGive = (mode: TenantContext["mode"]) => `(select case when m.permissions ? '*' then true when r.permissions ? '*' then false
                               when employee_branches($2) is null then true else r.permissions - ${"array[" + notOffered(mode).map((p) => `'${p}'`).join(",") + "]::text[]"} <@ m.permissions end
                     from employees x join roles m on m.tenant_id = x.tenant_id and m.id = x.role_id where x.tenant_id = $1 and x.id = $2)`;
const mayChangeSql = (mode: TenantContext["mode"]) => `(employee_branches($2) is null or (employee_branches(e.id) is not null and employee_branches(e.id) <@ employee_branches($2)
                       and coalesce((select ${mayGive(mode)} from roles r where r.tenant_id = e.tenant_id and r.id = e.role_id), true)))`;

async function mayChange(c: PoolClient, ctx: TenantContext, id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error("That member of staff was not found.");
  const r = await c.query(`select ${mayChangeSql(ctx.mode)} as ok from employees e where e.tenant_id = $1 and e.id = $3 and e.deleted_at is null`, [ctx.tenantId, ctx.employeeId, id]);
  if (r.rowCount !== 1) throw new Error("That member of staff was not found.");
  if (!r.rows[0].ok) throw new Error("They work at a branch you do not, or may do more than you. Someone who works at every branch can change them.");
}

// One change to the staff, in a transaction of its own; a refusal goes back to the page in words.
async function change<T>(ctx: TenantContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  try {
    return await withTenant(ctx, fn);
  } catch (e) {
    unstable_rethrow(e);
    const said = e instanceof Error ? e.message : "";
    // a sentence of this page's own, or the database's refusal in words
    back("error", branchRefusal(e) ?? (said.includes(" ") && !(e as { code?: string }).code ? said : "That could not be saved. Nothing was changed."));
  }
}

// Messages only: a PIN never goes in a URL.
function back(kind: "notice" | "error", message: string): never {
  redirect(`/backoffice/staff?${kind}=${encodeURIComponent(message)}`);
}

async function guard() {
  try {
    return await requirePerm("employees.edit");
  } catch (e) {
    unstable_rethrow(e); // a redirect to /login is not an error to report
    back("error", e instanceof Error ? e.message : "Not allowed.");
  }
}

async function addStaff(formData: FormData) {
  "use server";
  const ctx = await guard();
  const name = String(formData.get("name") ?? "").trim();
  const role = String(formData.get("role") ?? "");
  const pin = String(formData.get("pin") ?? "");
  if (!name) back("error", "Give the member of staff a name.");
  if (!isPin(pin)) back("error", "A PIN is 4 digits.");
  const at = String(formData.get("at") ?? "");
  await change(ctx, async (c) => {
    if (!UUID.test(role)) throw new Error("Pick a role.");
    const r = await c.query(`select ${mayGive(ctx.mode)} as ok from roles r where r.tenant_id = $1 and r.id = $3 and r.deleted_at is null`, [ctx.tenantId, ctx.employeeId, role]);
    if (r.rowCount !== 1) throw new Error("Pick a role.");
    if (!r.rows[0].ok) throw new Error("That role may do more than yours, so you cannot give it.");
    // the branch named, or every one this login works at (all of them, for a login that works everywhere)
    const mine = (await branches(c, ctx.tenantId)).map((b) => b.id);
    const stores = at ? mine.filter((b) => b === at) : mine;
    if (stores.length === 0) throw new Error("Pick the branch they work at.");
    await c.query(
      `with e as (insert into employees (tenant_id, name, role_id, pin_hash) values ($1, $2, $3, $4) returning id)
       insert into employee_stores (tenant_id, employee_id, store_id)
         select $1, e.id, s from e, unnest($5::uuid[]) s`,
      [ctx.tenantId, name, role, hashPin(pin), stores],
    );
  });
  revalidatePath("/backoffice/staff");
  back("notice", `${name} added. The tills get the change at their next sync.`);
}

async function setPin(formData: FormData) {
  "use server";
  const ctx = await guard();
  const id = String(formData.get("id") ?? "");
  const pin = String(formData.get("pin") ?? "");
  if (!isPin(pin)) back("error", "A PIN is 4 digits.");
  const name = await change(ctx, async (c) => {
    await mayChange(c, ctx, id);
    return c
      .query(`update employees set pin_hash = $3 where tenant_id = $1 and id = $2 and deleted_at is null returning name`, [
        ctx.tenantId,
        id,
        hashPin(pin),
      ])
      .then((r) => (r.rows[0]?.name as string | undefined) ?? null);
  });
  if (!name) back("error", "That member of staff was not found.");
  revalidatePath("/backoffice/staff");
  back("notice", `PIN set for ${name}. The tills get it at their next sync.`);
}

// Works at (multi-branch, 0136): the branches someone may use the tills of.
// Shown only to an account with two or more branches. At least one stays ticked.
async function setStores(formData: FormData) {
  "use server";
  const ctx = await guard();
  const id = String(formData.get("id") ?? "");
  const stores = formData.getAll("store").map(String).filter((s) => UUID.test(s));
  if (stores.length === 0) back("error", "Tick at least one branch.");
  const name = await change(ctx, async (c) => {
    await mayChange(c, ctx, id);
    const mine = (await branches(c, ctx.tenantId)).map((b) => b.id);
    if (!stores.every((s) => mine.includes(s))) throw new Error("That branch is not one of yours. Nothing was changed.");
    await c.query(`select employee_set_stores($1, $2, $3::uuid[])`, [ctx.tenantId, id, stores]);
    return ((await c.query(`select name from employees where tenant_id = $1 and id = $2`, [ctx.tenantId, id])).rows[0]?.name as string | undefined) ?? null;
  });
  revalidatePath("/backoffice/staff");
  back("notice", `Saved where ${name ?? "they"} work. The tills get the change at their next sync.`);
}

// The role someone holds: a cashier made the branch's manager. Not your own, which could shut you out of this page,
// and an owner's only by an owner.
async function setRole(formData: FormData) {
  "use server";
  const ctx = await guard();
  const id = String(formData.get("id") ?? "");
  const role = String(formData.get("role") ?? "");
  if (id === ctx.employeeId) back("error", "Your own role is changed by someone else.");
  const said = await change(ctx, async (c) => {
    await mayChange(c, ctx, id);
    const r = await c.query(
      `select r.name, ${mayGive(ctx.mode)} as ok,
              (select o.permissions ? '*' from employees e join roles o on o.tenant_id = e.tenant_id and o.id = e.role_id where e.tenant_id = $1 and e.id = $4) as owner,
              (select m.permissions ? '*' from employees x join roles m on m.tenant_id = x.tenant_id and m.id = x.role_id where x.tenant_id = $1 and x.id = $2) as "byOwner"
         from roles r where r.tenant_id = $1 and r.id::text = $3 and r.deleted_at is null`,
      [ctx.tenantId, ctx.employeeId, role, id],
    );
    if (r.rowCount !== 1) throw new Error("Pick a role.");
    if (!r.rows[0].ok) throw new Error("That role may do more than yours, so you cannot give it.");
    if (r.rows[0].owner && !r.rows[0].byOwner) throw new Error("An owner's role is changed by an owner.");
    const e = await c.query(`update employees set role_id = $3 where tenant_id = $1 and id = $2 and deleted_at is null returning name`, [ctx.tenantId, id, role]);
    return `${e.rows[0]?.name ?? "They"} is now ${r.rows[0].name}. The tills get the change at their next sync.`;
  });
  revalidatePath("/backoffice/staff");
  back("notice", said);
}

// Only staff who have no login of their own: a login is switched on and off by
// EasyPay, and switching off your own would lock you out of this page.
async function setActive(formData: FormData) {
  "use server";
  const ctx = await guard();
  const id = String(formData.get("id") ?? "");
  const active = formData.get("active") === "1";
  const name = await change(ctx, async (c) => {
    await mayChange(c, ctx, id);
    return c
      .query(
        `update employees set is_active = $3
          where tenant_id = $1 and id = $2 and deleted_at is null and auth_user_id is null returning name`,
        [ctx.tenantId, id, active],
      )
      .then((r) => (r.rows[0]?.name as string | undefined) ?? null);
  });
  if (!name) back("error", "That member of staff cannot be changed here.");
  revalidatePath("/backoffice/staff");
  back("notice", active ? `${name} can use the tills again.` : `${name} can no longer sign in at the tills.`);
}

export default async function StaffPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const data = await readTenant(ctx, async (c) => {
    const stores = await branches(c, ctx.tenantId);
    const picked = await pickedOf(stores);
    // everyone, or whoever works at the branch picked or at one of a limited login's
    const near = picked ? [picked.id] : isLimited(ctx) ? stores.map((b) => b.id) : null;
    const staff = await c.query(
      `select e.id, e.name, e.role_id, employee_branches(e.id) as at, ${mayChangeSql(ctx.mode)} as mine, r.name as role, e.pin_hash is not null as has_pin,
              e.auth_user_id is not null as has_login, e.is_active,
              array(select es.store_id::text from employee_stores es
                     where es.tenant_id = e.tenant_id and es.employee_id = e.id and es.deleted_at is null) as stores
         from employees e left join roles r on r.tenant_id = e.tenant_id and r.id = e.role_id
        where e.tenant_id = $1 and e.deleted_at is null
          and ($3::uuid[] is null or employee_branches(e.id) is null or employee_branches(e.id) && $3::uuid[])
        order by e.is_active desc, e.name`,
      [ctx.tenantId, ctx.employeeId, near],
    );
    const roles = await c.query(`select r.id, r.name from roles r where r.tenant_id = $1 and r.deleted_at is null and ${mayGive(ctx.mode)} order by r.name`, [ctx.tenantId, ctx.employeeId]);
    const may = await c.query(`select has_perm($1, 'employees.edit') as ok`, [ctx.employeeId]);
    return {
      staff: staff.rows as Staff[],
      roles: roles.rows as { id: string; name: string }[],
      stores,
      every: await everyBranchOf(c),
      picked,
      may: Boolean(may.rows[0]?.ok),
    };
  });
  const withPin = data.staff.filter((s) => s.is_active && s.has_pin).length;
  const many = data.every.length > 1;
  // the branches someone works at, in words; none, or all of them, is every branch
  const works = (s: Staff) => {
    const at = data.every.filter((b) => s.stores.includes(b.id));
    return at.length === 0 || at.length === data.every.length ? "Every branch" : someOf(at.map((b) => b.name));
  };
  const pinInput = (label: string) => (
    <input
      name="pin"
      type="password"
      inputMode="numeric"
      pattern="\d{4}"
      maxLength={4}
      autoComplete="off"
      placeholder="PIN"
      required
      size={6}
      aria-label={label}
    />
  );
  return (
    <div>
      <div className="page-head">
        <h1>Staff</h1>
        {data.stores.length > 1 && <div className="page-actions"><BranchPicker all={data.stores} picked={data.picked?.id ?? null} /></div>}
      </div>
      {sp.notice && (
        <div className="bo-banner">
          <strong>{sp.notice}</strong>
        </div>
      )}
      {sp.error && (
        <div className="bo-banner danger">
          <strong>{sp.error}</strong>
        </div>
      )}
      <div className={withPin === 0 ? "bo-banner warn" : "bo-banner"}>
        <strong>
          {withPin === 0 ? "No one has a PIN yet." : `${withPin} ${withPin === 1 ? "person has" : "people have"} a PIN.`}
        </strong>
        {withPin === 0
          ? "Until someone does, the tills open without asking who is selling, and every sale is recorded under the login the till was set up with. Give yourself a PIN first."
          : "At the till, staff clock in with their PIN, and each sale is recorded under the person who rang it up. Someone without a PIN cannot use the till."}
      </div>
      {data.may ? (
        <form action={addStaff} className="bo-toolbar">
          <input name="name" placeholder="Name" required maxLength={60} />
          <select name="role" defaultValue={data.roles.find((r) => r.name === "Cashier")?.id ?? ""} aria-label="Role">
            {data.roles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          {many && data.stores.length > 1 && (
            <select name="at" defaultValue={data.picked?.id ?? ""} aria-label="Works at">
              <option value="">{isLimited(ctx) ? "Works at all your branches" : "Works at every branch"}</option>
              {data.stores.map((b) => <option key={b.id} value={b.id}>Works at {b.name}</option>)}
            </select>
          )}
          {pinInput("PIN for the new member of staff")}
          <Submit>Add staff</Submit>
        </form>
      ) : (
        <p className="muted">Only the owner can add staff or change PINs.</p>
      )}
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Role</th>
            <th>PIN</th>
            <th>Back office login</th>
            <th>At the tills</th>
            {many && <th>Works at</th>}
            {data.may && <th>Change</th>}
          </tr>
        </thead>
        <tbody>
          {data.staff.map((s) => (
            <tr key={s.id}>
              <td>{s.name}</td>
              <td>{s.role ?? "none"}</td>
              <td>{s.has_pin ? "Set" : <span className="flag">Not set</span>}</td>
              <td>{s.has_login ? "Yes" : "No"}</td>
              <td>{s.is_active ? "Active" : <span className="muted">Switched off</span>}</td>
              {many && <td>{works(s)}</td>}
              {data.may && !s.mine && <td className="muted">Changed by someone who works at every branch</td>}
              {data.may && s.mine && (
                <td>
                  <div className="bo-toolbar" style={{ margin: 0 }}>
                    <form action={setPin} className="bo-toolbar" style={{ margin: 0 }}>
                      <input type="hidden" name="id" value={s.id} />
                      {pinInput(`New PIN for ${s.name}`)}
                      <Submit className="btn-quiet">
                        {s.has_pin ? "Change PIN" : "Set PIN"}
                      </Submit>
                    </form>
                    {s.id !== ctx.employeeId && data.roles.length > 0 && (
                      <details>
                        <summary className="btn-quiet" style={{ cursor: "pointer" }}>Role</summary>
                        <form action={setRole} className="bo-toolbar" style={{ marginTop: 8 }}>
                          <input type="hidden" name="id" value={s.id} />
                          <select name="role" defaultValue={s.role_id ?? ""} aria-label={`Role of ${s.name}`}>
                            {data.roles.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </select>
                          <Submit className="btn-quiet">Save</Submit>
                        </form>
                      </details>
                    )}
                    {many && data.stores.length > 1 && (
                      <details>
                        <summary className="btn-quiet" style={{ cursor: "pointer" }}>Branches</summary>
                        <form action={setStores} style={{ marginTop: 8 }}>
                          <input type="hidden" name="id" value={s.id} />
                          {data.stores.map((b) => (
                            <label key={b.id} className="check">
                              <input type="checkbox" name="store" value={b.id} defaultChecked={s.stores.length === 0 || s.stores.includes(b.id)} />
                              {b.name}
                            </label>
                          ))}
                          {s.has_login && <p className="muted" style={{ margin: "6px 0" }}>With some ticked, their login sees those branches only. Every branch ticked is the whole account.</p>}
                          <Submit className="btn-quiet">Save</Submit>
                        </form>
                      </details>
                    )}
                    {!s.has_login && (
                      <form action={setActive}>
                        <input type="hidden" name="id" value={s.id} />
                        <input type="hidden" name="active" value={s.is_active ? "0" : "1"} />
                        <Submit className="btn-quiet">
                          {s.is_active ? "Switch off" : "Switch on"}
                        </Submit>
                      </form>
                    )}
                  </div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
