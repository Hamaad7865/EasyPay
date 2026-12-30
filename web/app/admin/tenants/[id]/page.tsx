import { X509Certificate } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { addLogin as newLogin, addStore as newStore, addStores as newStores, setLoginBranches } from "@/lib/admin-branches";
import { db, everyBranch, withOwner, withTenant } from "@/lib/db";
import { hashPin, isPin } from "@/lib/pin";
import { isOffline } from "@/lib/plan";
import { adminMessage, PREMIUM_MRA, requirePlatformAdmin } from "@/lib/platform";
import { asMra, mraNotice, type ChecklistLine } from "@/lib/mra";
import { loginForRestaurant, passwordProblem, removeLogin, setLoginPassword } from "@/lib/platform-auth";
import { storeLines } from "@/lib/store-lines";
import { newTillCode, replaceTillCode, setStorePlatform as storePlatform } from "@/lib/till-codes";
import { asTillPlatform, PLATFORM_WORDS } from "@/lib/till-platform";
import { AS_COOKIE, AS_PATH, adminInside } from "@/lib/tenant";
import type { StoresAnswer } from "./many-stores";
import type { CodeAnswer, TabletCode } from "./tablets";
import type { MraConnection } from "./mra";
import { type Audit, type Login, type Setup, type Store, type Tenant, TenantView, type Till } from "./view";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function back(tenantId: string, kind: "error" | "notice", message: string): never {
  redirect(`/admin/tenants/${tenantId}?${kind}=${encodeURIComponent(message)}`);
}

// Every action re-checks the admin and reads the tenant id from the form, then
// goes through a platform.* function that writes its own audit row.
async function tenantOf(formData: FormData): Promise<{ adminId: string; tenantId: string }> {
  const admin = await requirePlatformAdmin();
  const tenantId = String(formData.get("tenant") ?? "");
  if (!UUID.test(tenantId)) notFound();
  return { adminId: admin.userId, tenantId };
}

// Premium MRA is the premium plan with the MRA switched on (0116): choosing it
// makes the client premium (an offline one is connected to the cloud so) and
// starts its move. A client on MRA leaves it through its MRA part, not this list.
async function setPlan(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const plan = String(formData.get("plan") ?? "");
  const now = (await db().query(`select mra from tenants where id = $1 and deleted_at is null`, [tenantId])).rows[0];
  if (!now) notFound();
  const onMraNow = now.mra !== "off";
  if (onMraNow && plan === PREMIUM_MRA) back(tenantId, "notice", "This client is on Premium MRA already.");
  if (onMraNow) back(tenantId, "error", adminMessage(new Error("mra-needs-premium")));
  try {
    await db().query(`select platform.set_tenant_plan($1, $2, $3)`, [adminId, tenantId, plan === PREMIUM_MRA ? "premium" : plan]);
    if (plan === PREMIUM_MRA) await db().query(`select platform.set_tenant_mra($1, $2, 'setting_up')`, [adminId, tenantId]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(
    tenantId,
    "notice",
    plan === PREMIUM_MRA ? "Premium MRA: the move has started. What it still needs is listed under MRA e-invoicing." : "Plan changed.",
  );
}

// A Premium MRA client's state (0116, 0132): setting up and training both
// ways, training to live, or back to plain Premium. The database says which
// moves are allowed and what a move still needs.
async function setMra(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const state = asMra(formData.get("state"));
  try {
    await db().query(`select platform.set_tenant_mra($1, $2, $3)`, [adminId, tenantId, String(formData.get("state") ?? "")]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", mraNotice(state));
}

// The MRA's address and public key (0132), typed once for every client on
// MRA: each of their tills seals its login with the key, and receives both
// with its settings, so a new certificate needs no app update.
async function setMraConnection(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  let n = 0;
  try {
    const r = await db().query(`select platform.set_mra_connection($1, $2, $3) as n`, [
      adminId,
      String(formData.get("url") ?? ""),
      String(formData.get("certificate") ?? "").replace(/\r\n/g, "\n"),
    ]);
    n = Number(r.rows[0]?.n ?? 0);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", `MRA connection saved. The tills of ${n} ${n === 1 ? "client" : "clients"} on MRA receive it with their next sync.`);
}

// The ID the MRA gave each till, as typed in the MRA part: every field is sent
// in one statement (0118), which writes (and audits) only a changed one, clears
// the changed ones first so two tills can swap their IDs, and saves nothing if
// one is refused. Saved one till at a time, a refusal left an ID cleared.
async function setTillMraIds(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const ids: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    const till = key.startsWith("mra_") ? key.slice(4) : "";
    if (UUID.test(till)) ids[till] = String(value).trim();
  }
  try {
    await db().query(`select platform.set_till_mra_ids($1, $2, $3::jsonb)`, [adminId, tenantId, JSON.stringify(ids)]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "EBS MRA IDs saved.");
}

// "Login to back office": EasyPay goes into an offline client's back office,
// to set the business up for its owner (lib/tenant.ts, adminInside). Only an
// offline client's: it has none of its own, and nothing of its sales is here.
// What the tablet has of it comes when someone taps "Get changes from
// EasyPay" on it. That the admin went in is written in what was done here;
// the cookie it leaves names the client and nothing else, lasts a working
// day, and is asked about again on every page of the back office.
async function openBackOffice(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const found = await db().query(`select plan from tenants where id = $1 and deleted_at is null`, [tenantId]);
  if (!found.rowCount) notFound();
  if (!isOffline(found.rows[0].plan)) {
    back(tenantId, "error", "Only an offline client's back office is opened from here. A client on another plan has its own, and signs in to it.");
  }
  if (!(await adminInside(adminId, tenantId))) {
    back(tenantId, "error", "This client has nobody whose role holds everything, so there is no owner to set it up as. Add a login with the Owner role first.");
  }
  await db().query(
    `insert into platform.audit (admin_auth_user_id, action, tenant_id, detail) values ($1, 'backoffice.open', $2, '{}'::jsonb)`,
    [adminId, tenantId],
  );
  (await cookies()).set(AS_COOKIE, tenantId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: AS_PATH,
    maxAge: 8 * 60 * 60,
  });
  redirect("/backoffice");
}

// The extras a client pays for beyond its plan (0113): deposits, for now. The
// tills learn them through the settings they pull, as they learn the plan.
async function setFeatures(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const features = ["deposits", "accounts"].filter((f) => formData.get(f) === "on");
  try {
    await db().query(`select platform.set_tenant_features($1, $2, $3::text[])`, [adminId, tenantId, features]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(
    tenantId,
    "notice",
    (features.length ? `Extras now: ${features.map((f) => (f === "accounts" ? "customer accounts" : f)).join(", ")}. The tills take it at their next sync; a tablet working alone when it gets changes from EasyPay.` : "No extras now.") +
      " Deposits already taken and bills already on account can still be dealt with at a till.",
  );
}

async function setBusinessType(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  try {
    await db().query(`select platform.set_tenant_business_type($1, $2, $3)`, [adminId, tenantId, String(formData.get("type") ?? "")]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Business type saved. Their back office follows at once, their tills at the next sync.");
}

async function setStatus(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const status = String(formData.get("status") ?? "");
  try {
    await db().query(`select platform.set_tenant_status($1, $2, $3, $4)`, [
      adminId,
      tenantId,
      status,
      String(formData.get("reason") ?? ""),
    ]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", status === "active" ? "Reactivated." : "Suspended. Their tills still sync sales already made.");
}

async function addLogin(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const role = String(formData.get("role") ?? "");
  const password = String(formData.get("password") ?? "");
  if (!name) back(tenantId, "error", "Give the person's name.");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) back(tenantId, "error", "That email address does not look right.");
  const weak = passwordProblem(password);
  if (weak) back(tenantId, "error", weak);

  const login = await loginForRestaurant({ email, password, name });
  if (!login.ok) back(tenantId, "error", login.message);
  const { userId, created } = login as { userId: string; created: boolean };
  // one branch, or every branch when none is named
  const store = String(formData.get("store") ?? "");
  try {
    await withOwner((c) => newLogin(c, adminId, tenantId, { name, role, userId, store: UUID.test(store) ? store : null }));
  } catch (e) {
    if (created) await removeLogin(userId);
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(
    tenantId,
    "notice",
    created
      ? "Login created. Give them the password."
      : "That email already had a login: it is now linked here, with the password you typed.",
  );
}

async function setPassword(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const employeeId = String(formData.get("employee") ?? "");
  const password = String(formData.get("password") ?? "");
  if (!UUID.test(employeeId)) notFound();
  const weak = passwordProblem(password);
  if (weak) back(tenantId, "error", weak);
  // the auth user is looked up here, never taken from the form
  const found = await db().query(
    `select auth_user_id from employees where id = $1 and tenant_id = $2 and deleted_at is null`,
    [employeeId, tenantId],
  );
  const userId = found.rows[0]?.auth_user_id as string | undefined;
  if (!userId) back(tenantId, "error", "That login does not exist.");
  const changed = await setLoginPassword(userId as string, password);
  if (!changed.ok) back(tenantId, "error", changed.message);
  await db().query(
    `insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
     values ($1, 'login.password', $2, jsonb_build_object('employee_id', $3::text))`,
    [adminId, tenantId, employeeId],
  );
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Password changed. Give them the new one.");
}

// The PIN a login opens the till with. A client's staff get theirs from the
// client, under Staff in its back office; this is for a client being started,
// so that its owner can open the till the day it is handed over. Written the
// way that page writes it (the till checks the same hash, offline). The PIN
// goes nowhere else: not into the audit log, not into a URL.
async function setPin(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const employeeId = String(formData.get("employee") ?? "");
  const pin = String(formData.get("pin") ?? "");
  if (!UUID.test(employeeId)) notFound();
  if (!isPin(pin)) back(tenantId, "error", "A PIN is 4 digits.");
  const name = await withTenant(everyBranch(tenantId), (c) =>
    c
      .query(
        `update employees set pin_hash = $3
          where tenant_id = $1 and id = $2 and deleted_at is null and auth_user_id is not null returning name`,
        [tenantId, employeeId, hashPin(pin)],
      )
      .then((r) => (r.rows[0]?.name as string | undefined) ?? null),
  );
  if (!name) back(tenantId, "error", "That login does not exist.");
  await db().query(
    `insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
     values ($1, 'login.pin', $2, jsonb_build_object('employee_id', $3::text))`,
    [adminId, tenantId, employeeId],
  );
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", `PIN set for ${name}. Give it to them. A till has it after its next sync.`);
}

async function setDetails(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  try {
    await db().query(`select platform.set_tenant_details($1, $2, $3, $4, $5)`, [
      adminId,
      tenantId,
      String(formData.get("name") ?? ""),
      String(formData.get("brn") ?? ""),
      String(formData.get("vat") ?? ""),
    ]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Details saved.");
}

async function addStore(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  try {
    const platform = asTillPlatform(formData.get("platform"));
    if (!platform) throw new Error("bad-platform");
    await withOwner((c) => newStore(c, adminId, tenantId, { name: String(formData.get("name") ?? ""), code: String(formData.get("code") ?? "") }, platform));
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Store added. Whoever works at every store works at it too.");
}

// Many stores at once: a line each, its name, code, address and phone, read as the page showed them
// (lib/store-lines.ts). All of them are added or none, addresses and phones with them, and a refusal leaves the list in
// its box.
async function addStores(_was: StoresAnswer, formData: FormData): Promise<StoresAnswer> {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const taken = ((await db().query(`select code from stores where tenant_id = $1`, [tenantId])).rows as { code: string }[]).map((r) => r.code);
  const typed = storeLines(String(formData.get("stores") ?? ""), taken);
  const platform = asTillPlatform(formData.get("platform"));
  if (!platform) return { error: adminMessage(new Error("bad-platform")) };
  if (typed.length === 0) return { error: "Type a store on each line, as: Rose Hill, RH", platform };
  const wrong = typed.find((s) => s.error);
  if (wrong) return { error: `Line ${wrong.line} (${wrong.name}): ${wrong.error} None of them was added.`, platform };
  try {
    await withOwner((c) => newStores(c, adminId, tenantId, typed, platform));
  } catch (e) {
    const bad = /^bad-line:(\d+):(.+)$/.exec(e instanceof Error ? e.message : "");
    return { platform, error: bad ? `Line ${bad[1]} (${typed[Number(bad[1]) - 1]?.name ?? ""}): ${adminMessage(new Error(bad[2]))} None of them was added.` : adminMessage(e) };
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", `${typed.length} ${typed.length === 1 ? "store" : "stores"} added. Whoever works at every store works at them too.`);
}

// What a store's tills run on (0166): what its next code starts from. The tills it has, and the codes made, stay as they are.
async function setStorePlatform(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const storeId = String(formData.get("store") ?? "");
  const platform = asTillPlatform(formData.get("platform"));
  if (!UUID.test(storeId) || !platform) notFound();
  const owned = await db().query(`select name from stores where id = $1 and tenant_id = $2 and deleted_at is null`, [storeId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That store does not exist.");
  try {
    await withOwner((c) => storePlatform(c, adminId, storeId, platform));
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", `New tills of ${owned.rows[0].name} are ${PLATFORM_WORDS[platform]} ones now. The tills it has, and the codes already made, stay as they are.`);
}

// Where a login works: some stores, whose figures and stock are then all it sees, or every store (none ticked).
async function setBranches(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const employeeId = String(formData.get("employee") ?? "");
  if (!UUID.test(employeeId)) notFound();
  const stores = formData.getAll("store").map(String).filter((s) => UUID.test(s));
  try {
    await withOwner((c) => setLoginBranches(c, adminId, tenantId, employeeId, stores));
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", stores.length ? "Saved where that login works. It sees those stores only." : "That login works at every store.");
}

async function setTillActive(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const deviceId = String(formData.get("device") ?? "");
  const active = formData.get("active") === "true";
  if (!UUID.test(deviceId)) notFound();
  const owned = await db().query(`select 1 from pos_devices where id = $1 and tenant_id = $2`, [deviceId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That till does not exist.");
  try {
    await db().query(`select platform.set_device_active($1, $2, $3)`, [adminId, deviceId, active]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(
    tenantId,
    "notice",
    active
      ? "Till reactivated."
      : "Till deactivated: it cannot register again. A till that is still signed in keeps selling and syncing; switch its login off to stop that.",
  );
}

// A code that sets up one tablet (migration 0099). The code is the answer to
// the form and is shown on the page that asked, once: it is never put in the
// page's address, as a notice is, nor in what was done here.
async function addTablet(_was: CodeAnswer, formData: FormData): Promise<CodeAnswer> {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const storeId = String(formData.get("store") ?? "");
  const platform = asTillPlatform(formData.get("platform"));
  if (!UUID.test(storeId)) notFound();
  if (!platform) return { error: adminMessage(new Error("bad-platform")) };
  const owned = await db().query(`select name from stores where id = $1 and tenant_id = $2 and deleted_at is null`, [storeId, tenantId]);
  if (!owned.rowCount) return { error: "That store does not exist." };
  try {
    const made = await withOwner((c) => newTillCode(c, adminId, storeId, platform));
    revalidatePath(`/admin/tenants/${tenantId}`);
    return { id: made.id, code: made.code, platform, what: `Code for a new ${PLATFORM_WORDS[platform]} till in ${owned.rows[0].name}` };
  } catch (e) {
    return { error: adminMessage(e) };
  }
}

// The tablet of a till is being replaced: the till's key ends at once, and the
// tablet set up with the new code becomes that till.
async function moveTablet(_was: CodeAnswer, formData: FormData): Promise<CodeAnswer> {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const deviceId = String(formData.get("device") ?? "");
  const platform = asTillPlatform(formData.get("platform"));
  if (!UUID.test(deviceId)) notFound();
  if (!platform) return { error: adminMessage(new Error("bad-platform")) };
  const owned = await db().query(`select name, code from pos_devices where id = $1 and tenant_id = $2`, [deviceId, tenantId]);
  if (!owned.rowCount) return { error: "That till does not exist." };
  try {
    const made = await withOwner((c) => replaceTillCode(c, adminId, deviceId, platform));
    revalidatePath(`/admin/tenants/${tenantId}`);
    return { id: made.id, code: made.code, platform, what: `Code for the ${PLATFORM_WORDS[platform]} till that replaces ${owned.rows[0].name} (${owned.rows[0].code})` };
  } catch (e) {
    return { error: adminMessage(e) };
  }
}

async function endCode(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const codeId = String(formData.get("code") ?? "");
  if (!UUID.test(codeId)) notFound();
  const owned = await db().query(`select 1 from tablet_codes where id = $1 and tenant_id = $2`, [codeId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That code does not exist.");
  try {
    await db().query(`select platform.tablet_code_end($1, $2)`, [adminId, codeId]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Code taken back. It sets up nothing now.");
}

// A code that waits or is over is taken off the list (migration 0104). One in
// use is a tablet at work: it goes with its till.
async function removeCode(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const codeId = String(formData.get("code") ?? "");
  if (!UUID.test(codeId)) notFound();
  const owned = await db().query(`select 1 from tablet_codes where id = $1 and tenant_id = $2`, [codeId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That code does not exist.");
  try {
    await db().query(`select platform.remove_code($1, $2)`, [adminId, codeId]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", "Code removed.");
}

// A till with nothing recorded is removed, with its key and its codes: its
// number is free again. What the database refuses (a till that sold, or the
// till of a live client that runs on its tablet) comes back in words.
async function removeTill(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const deviceId = String(formData.get("device") ?? "");
  if (!UUID.test(deviceId)) notFound();
  const owned = await db().query(`select name from pos_devices where id = $1 and tenant_id = $2`, [deviceId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That till does not exist.");
  try {
    await db().query(`select platform.remove_till($1, $2)`, [adminId, deviceId]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  revalidatePath("/admin");
  back(
    tenantId,
    "notice",
    `${owned.rows[0].name} removed, with its key and its codes. The tablet that was it is set up again only after the EasyPay app's data is cleared on it.`,
  );
}

// A till's name and code (migration 0158). The code is in every number the
// till gives: once something carries it the database keeps it, and says why.
async function renameTill(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const deviceId = String(formData.get("device") ?? "");
  if (!UUID.test(deviceId)) notFound();
  const owned = await db().query(`select 1 from pos_devices where id = $1 and tenant_id = $2`, [deviceId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That till does not exist.");
  const name = String(formData.get("name") ?? "").trim();
  const code = String(formData.get("code") ?? "").trim().toUpperCase();
  try {
    await db().query(`select platform.rename_till($1, $2, $3, $4)`, [adminId, deviceId, name, code]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", `The till is ${name} (${code}). Its tablet shows it after its next sync, and its next receipt carries ${code}.`);
}

// Go live (migration 0157). A client in the cloud is cleared as its owner's Go
// live on the till clears it: its test sales go, what they took off the
// shelves is put back, its tills stay signed in and each empties itself at its
// next sync. So its name is typed, as its own "Delete all transactions" asks.
// An offline client's trying is on its tablets: it is only put live.
async function goLive(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const found = await db().query(`select name, lower(btrim(coalesce(plan, ''))) = 'offline' as offline from tenants where id = $1 and deleted_at is null`, [tenantId]);
  if (!found.rowCount) notFound();
  const offline = found.rows[0].offline === true;
  if (!offline && String(formData.get("confirm") ?? "").trim().toLowerCase() !== String(found.rows[0].name).trim().toLowerCase()) {
    back(tenantId, "error", "The name you typed is not this client's name. Nothing was cleared and it is still being set up.");
  }
  try {
    await db().query(`select platform.go_live($1, $2)`, [adminId, tenantId]);
  } catch (e) {
    // a till that was sending at that moment held a row: nothing was done
    const busy = e instanceof Error && /lock timeout|deadlock/i.test(e.message);
    back(tenantId, "error", busy ? "A till was sending its sales at that moment. Nothing was cleared: try again." : adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  revalidatePath("/admin");
  back(
    tenantId,
    "notice",
    offline
      ? "This client is live. Each of its tablets clears what was rung up on it with its own Go live."
      : "This client is live: its test sales are gone and what they took off the shelves is back. Each till empties itself at its next sync and stays signed in. A till older than 0.9.38 has to be updated before it syncs again.",
  );
}

async function backToSettingUp(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  try {
    await db().query(`select platform.back_to_setting_up($1, $2)`, [adminId, tenantId]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  revalidatePath("/admin");
  back(tenantId, "notice", "This client is being set up again.");
}

async function setActive(formData: FormData) {
  "use server";
  const { adminId, tenantId } = await tenantOf(formData);
  const employeeId = String(formData.get("employee") ?? "");
  const active = formData.get("active") === "true";
  if (!UUID.test(employeeId)) notFound();
  const owned = await db().query(`select 1 from employees where id = $1 and tenant_id = $2`, [employeeId, tenantId]);
  if (!owned.rowCount) back(tenantId, "error", "That login does not exist.");
  try {
    await db().query(`select platform.set_login_active($1, $2, $3)`, [adminId, employeeId, active]);
  } catch (e) {
    back(tenantId, "error", adminMessage(e));
  }
  revalidatePath(`/admin/tenants/${tenantId}`);
  back(tenantId, "notice", active ? "Login switched on." : "Login switched off.");
}

export default async function TenantPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; notice?: string }>;
}) {
  const admin = await requirePlatformAdmin();
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const pool = db();
  const tenant = (
    await pool.query(
      `select id, name, brn, vat_number, plan, business_type, status, status_reason, status_changed_at, created_at, features, mra
         from tenants where id = $1 and deleted_at is null`,
      [id],
    )
  ).rows[0] as Tenant | undefined;
  if (!tenant) notFound();
  const [stores, tills, logins, roles, audit, codes, setup] = await Promise.all([
    pool
      .query(
        `select s.id, s.name, s.code, s.till_platform
           from stores s where s.tenant_id = $1 and s.deleted_at is null order by s.created_at`,
        [id],
      )
      .then((r) => r.rows as Store[]),
    pool
      .query(
        `select d.id, d.store_id, d.name, d.code, d.platform, d.app_version, d.last_seen_at, d.last_receipt_seq, d.mra_ebs_id, d.mra_status,
                d.deleted_at is null as active, platform.till_is_bare(d.tenant_id, d.id) as bare
           from pos_devices d where d.tenant_id = $1 order by d.created_at`,
        [id],
      )
      .then((r) => r.rows as Till[]),
    pool
      .query(
        `select e.id, e.name, r.name as role, e.is_active, u.email, e.pin_hash is not null as has_pin, employee_branches(e.id) as stores
           from employees e
           left join roles r on r.id = e.role_id
           left join neon_auth."user" u on u.id = e.auth_user_id
          where e.tenant_id = $1 and e.deleted_at is null and e.auth_user_id is not null
          order by e.created_at`,
        [id],
      )
      .then((r) => r.rows as Login[]),
    pool
      .query(`select name from roles where tenant_id = $1 and deleted_at is null order by name`, [id])
      .then((r) => r.rows.map((x) => x.name as string)),
    pool
      .query(
        // a code's line says what the code is for (0166)
        `select a.action, a.detail || coalesce(jsonb_build_object('platform', k.platform), '{}') as detail, a.created_at, p.email as admin
           from platform.audit a left join platform.admins p on p.auth_user_id = a.admin_auth_user_id
           left join tablet_codes k on k.tenant_id = a.tenant_id and k.id::text = a.detail->>'code_id'
          where a.tenant_id = $1 order by a.created_at desc limit 30`,
        [id],
      )
      .then((r) => r.rows as Audit[]),
    pool
      .query(
        `select x || jsonb_build_object('platform', k.platform) as code
           from jsonb_array_elements(platform.tablet_codes($1)) with ordinality as l(x, n)
           join tablet_codes k on k.id = (x->>'id')::uuid order by l.n`,
        [id],
      )
      .then((r) => r.rows.map((x) => x.code as TabletCode)),
    pool
      .query(
        `select platform.is_setting_up($1) as "settingUp",
                (select count(*)::int from receipts where tenant_id = $1) as receipts,
                (select count(*)::int from tickets where tenant_id = $1) as orders`,
        [id],
      )
      .then((r) => r.rows[0] as Setup),
  ]);
  // what a Premium MRA client's move still lacks (0116)
  const checklist =
    tenant.mra !== "off"
      ? (((await pool.query(`select platform.mra_checklist($1, $2) as r`, [admin.userId, id])).rows[0]?.r ?? []) as ChecklistLine[])
      : [];
  // the MRA's address and public key, shared by every client on MRA (0132)
  const mraConnection: MraConnection | null =
    tenant.mra !== "off"
      ? await pool
          .query(`select url, certificate, updated_at from platform.mra_connection where id = 1`)
          .then((r) => {
            const row = r.rows[0] as { url: string; certificate: string; updated_at: string } | undefined;
            if (!row) return null;
            let validTo: string | null = null;
            try {
              validTo = new X509Certificate(row.certificate).validTo;
            } catch {
              validTo = null;
            }
            return { url: row.url, validTo, updatedAt: row.updated_at };
          })
      : null;
  return (
    <TenantView
      tenant={tenant}
      stores={stores}
      tills={tills}
      logins={logins}
      roles={roles}
      audit={audit}
      codes={codes}
      setup={setup}
      checklist={checklist}
      mraConnection={mraConnection}
      error={sp.error}
      notice={sp.notice}
      actions={{
        setDetails, setPlan, setFeatures, setBusinessType, setStatus, addStore, addStores, setStorePlatform, setBranches, setTillActive, addLogin, setPassword, setPin, setActive,
        addTablet, moveTablet, endCode, openBackOffice, removeTill, renameTill, removeCode, goLive, backToSettingUp,
        setMra, setTillMraIds, setMraConnection,
      }}
    />
  );
}
