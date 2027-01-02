// A shop's gift receipts (migration 0167): one printed, one cancelled, and what comes off them when goods come back.
// The rules are here and the database is asked in plain SQL, as with stock between branches (stock-between.ts).
//
// The back office (its Gift receipts page) and the till API (hello.ts, by way of till-transfers.ts) share this file.
// Every function runs inside its caller's transaction, as the tenant's role, and a refusal is thrown before the
// caller commits.
import { type Db, Refusal, type Who } from "./stock-between";

const refuse = (code: string): never => {
  throw new Refusal(code);
};

// One line of a slip: the order line it is, and how much of it is on the slip and has come back, in thousandths.
export type GiftLine = { line: string; name: string; qty: number; back: number };
type Slip = { id: string; code: string; receipt_id: string; valid_to: string; status: "open" | "used" | "void"; lines: GiftLine[] };

const SLIP = `id, code, receipt_id, valid_to::text as valid_to, status, lines`;
export const GIFT_CODE = /^GR[0-9A-Z]{6,20}$/;

// A slip was printed. lines: what is on it, null for everything on the receipt. No right is asked: it gives nothing
// away that the sale did not.
export async function printGift(
  c: Db, who: Who,
  g: { id: string; code: string; receipt: string; store: string; device: string; validTo: string; printedAt: string | null; lines: { line: string; qty: number }[] | null },
): Promise<{ gift_receipt_id: string; code: string }> {
  if (!GIFT_CODE.test(g.code)) refuse("bad-payload");
  if (!(await c.query(`select 1 from pos_devices where id = $1 and store_id = $2 and tenant_id = $3`, [g.device, g.store, who.tenant])).rows.length) refuse("bad-device");
  // a year is the longest the setting goes; two days more for the till's own clock and time zone
  const sale = (
    await c.query(`select $3::date > device_time::date + 367 as far from receipts where id = $1 and tenant_id = $2 and type = 'sale' and deleted_at is null`, [g.receipt, who.tenant, g.validTo])
  ).rows[0] as { far: boolean } | undefined;
  if (!sale) return refuse("bad-receipt");
  if (sale.far) refuse("bad-payload");
  const sold = (
    await c.query(`select ticket_line_id as line, name_snapshot as name, qty from receipt_lines where tenant_id = $1 and receipt_id = $2 and deleted_at is null order by ticket_line_id`, [who.tenant, g.receipt])
  ).rows as { line: string; name: string; qty: number }[];
  let on = sold;
  if (g.lines) {
    if (!g.lines.length) refuse("bad-payload");
    const asked = new Map<string, number>();
    for (const l of g.lines) asked.set(l.line, (asked.get(l.line) ?? 0) + l.qty);
    on = sold.filter((s) => asked.has(s.line)).map((s) => ({ ...s, qty: asked.get(s.line) as number }));
    // a line of another sale, or more of one than was sold
    if (on.length !== asked.size || on.some((l) => l.qty <= 0 || l.qty > (sold.find((s) => s.line === l.line)?.qty ?? 0))) refuse("bad-line");
  }
  if (!on.length) refuse("bad-line");
  await c.query(
    `insert into gift_receipts (id, tenant_id, store_id, device_id, code, receipt_id, valid_to, lines, printed_by, printed_at)
     values ($1, $2, $3, $4, $5, $6, $7::date, $8::jsonb, $9, least(now(), coalesce($10::timestamptz, now())))`,
    [g.id, who.tenant, g.store, g.device, g.code, g.receipt, g.validTo, JSON.stringify(on.map((l) => ({ line: l.line, name: l.name, qty: l.qty, back: 0 }))), who.employee, g.printedAt],
  );
  // it may reach the server after the goods came back
  await settleGifts(c, who.tenant, g.receipt);
  return { gift_receipt_id: g.id, code: g.code };
}

// The back office cancels one, with a reason. The tills refuse it from their next sync.
export async function voidGift(c: Db, who: Who, id: string, reason: string): Promise<void> {
  const why = Array.from(reason.trim()).slice(0, 200).join("");
  if (!why) refuse("bad-payload");
  const was = (await c.query(`select status from gift_receipts where id = $1 and tenant_id = $2 and deleted_at is null for update`, [id, who.tenant])).rows[0];
  if (!was) refuse("bad-gift");
  if (was.status !== "open") refuse("gift-closed");
  await c.query(`update gift_receipts set status = 'void', void_reason = $3, voided_by = $4, voided_at = now() where id = $1 and tenant_id = $2`, [id, who.tenant, why, who.employee]);
}

const store = (c: Db, tenant: string, id: string, lines: GiftLine[], refund: string | null) =>
  c.query(
    `update gift_receipts set lines = $3::jsonb, refund_id = $4, used_at = now(), status = case when status = 'open' and $5 then 'used' else status end where id = $1 and tenant_id = $2`,
    [id, tenant, JSON.stringify(lines), refund, lines.every((l) => l.back >= l.qty)],
  );

// What is still out of a sale is all that its slips can bring back. Goods that came back another way (on the sale's
// own receipt, on another slip, refunded) are no longer on a slip: its line is held to what the customer still has.
// A line sold three times with one of them on a slip is left alone until fewer than that one are out. Done when goods
// come back, and when a slip reaches the server after they did. The slip's refund is the last that took from it.
export async function settleGifts(c: Db, tenant: string, sale: string): Promise<void> {
  const slips = (
    await c.query(`select ${SLIP} from gift_receipts where tenant_id = $1 and receipt_id = $2 and status = 'open' and deleted_at is null order by id for update`, [tenant, sale])
  ).rows as Slip[];
  if (!slips.length) return;
  const out = new Map<string, number>();
  for (const r of (
    await c.query(
      `select rl.ticket_line_id as line, sum(case when r.id = $2 then rl.qty else -rl.qty end)::int as qty
         from receipts r join receipt_lines rl on rl.tenant_id = r.tenant_id and rl.receipt_id = r.id and rl.deleted_at is null
        where r.tenant_id = $1 and (r.id = $2 or r.refund_of = $2) and r.deleted_at is null group by 1`,
      [tenant, sale],
    )
  ).rows) out.set(r.line, Math.max(0, r.qty));
  let last: string | null | undefined;
  for (const s of slips) {
    const lines = s.lines.map((l) => ({ ...l, back: Math.max(l.back, l.qty - (out.get(l.line) ?? 0)) }));
    if (lines.every((l, i) => l.back === s.lines[i].back)) continue;
    if (last === undefined) {
      last = (await c.query(`select id from receipts where tenant_id = $1 and refund_of = $2 and deleted_at is null order by created_at desc, device_time desc limit 1`, [tenant, sale])).rows[0]?.id ?? null;
    }
    await store(c, tenant, s.id, lines, last as string | null);
  }
}

// Goods brought back on a gift receipt, as the till sends it: a refund that names the slip (`gift`).
type Back = { sale: string | null; store: string | null; at: string | null; lines: { line: string | null; qty: number }[] | null };
// What is wrong with the slip for these goods, if anything; and whether it lets whoever is at the till take them back
// alone: up to the date printed on it. The day is the branch's when the till did it, so an exchange made offline on
// the last day is not late. One that was cancelled, that is for another sale, or that no longer has these goods on it
// lets nobody do anything: the sale's own window decides, and it is flagged (flagGift).
export type Shown = { slip: Slip | null; why: "not-found" | "other-sale" | "void" | "used" | null; opens: boolean };
export async function showGift(c: Db, tenant: string, id: string | null, b: Back): Promise<Shown> {
  const slip = id
    ? ((await c.query(`select ${SLIP} from gift_receipts where tenant_id = $1 and id = $2 and deleted_at is null for update`, [tenant, id])).rows[0] as Slip | undefined) ?? null
    : null;
  if (!slip) return { slip, why: "not-found", opens: false };
  const enough = (x: { line: string | null; qty: number }) => slip.lines.some((g) => g.line === x.line && g.qty - g.back >= x.qty);
  const why = slip.receipt_id !== b.sale ? "other-sale" : slip.status === "void" ? "void" : slip.status === "used" || (b.lines && !b.lines.every(enough)) ? "used" : null;
  if (why) return { slip, why, opens: false };
  const day = await c.query(
    `select (least(now(), coalesce($3::timestamptz, now())) at time zone coalesce((select timezone from stores where id = $1 and tenant_id = $2), 'UTC'))::date <= $4::date as ok`,
    [b.store, tenant, b.at, slip.valid_to],
  );
  return { slip, why, opens: day.rows[0].ok };
}

// A gift receipt gives no money back, also where the shop refunds: only to the new sale, or a credit note where the
// shop gives those (push_refund_create holds it to that). What goes off a bill on account moves no money.
export async function givesMoney(c: Db, tenant: string, types: string[]): Promise<boolean> {
  if (!types.length) return false;
  return (await c.query(`select 1 from payment_types where tenant_id = $1 and id = any($2::uuid[]) and kind not in ('exchange', 'credit_note', 'account') limit 1`, [tenant, types])).rows.length > 0;
}

// The slip opens the window for these goods: whoever is at the till takes them back alone, past the shop's days to
// return too. What stores a refund (push_refund_create) reads those days from the settings, and nothing else tells
// it, so they are wide open while `fn` runs and put back as they were after. All in the caller's transaction: nobody
// else sees the days change, and if anything fails they never did.
export async function withWindowOpen<T>(c: Db, tenant: string, sale: string, fn: () => Promise<T>): Promise<T> {
  const age = (await c.query(`select extract(day from (now() - device_time))::int as days from receipts where tenant_id = $1 and id = $2`, [tenant, sale])).rows[0]?.days as number | undefined;
  const was = (await c.query(`select data->'returnDays' as days from pos_settings where tenant_id = $1 and deleted_at is null for update`, [tenant])).rows[0] as { days: unknown } | undefined;
  const days = Number(was?.days ?? 7);
  // inside the shop's own days nothing has to open
  if (!was || age === undefined || (days > 0 && age <= days)) return fn();
  await c.query(`update pos_settings set data = data || '{"returnDays": 100000}'::jsonb where tenant_id = $1 and deleted_at is null`, [tenant]);
  const out = await fn();
  if (was.days === null || was.days === undefined) await c.query(`update pos_settings set data = data - 'returnDays' where tenant_id = $1 and deleted_at is null`, [tenant]);
  else await c.query(`update pos_settings set data = data || jsonb_build_object('returnDays', $2::jsonb) where tenant_id = $1 and deleted_at is null`, [tenant, JSON.stringify(was.days)]);
  return out;
}

// The refund is stored: what came back is written on its slip, all of it back and the slip is used up; and a slip that
// should not have been taken is flagged for someone to look at, the customer having the goods by then.
export async function tookGift(c: Db, tenant: string, shown: Shown, code: string | null, refund: string, sale: string): Promise<void> {
  if (shown.why) {
    await c.query(`insert into receipt_reviews (tenant_id, receipt_id, reason, detail) values ($1, $2, 'gift-receipt-refused', $3::jsonb)`, [
      tenant, refund, JSON.stringify({ why: shown.why, code: shown.slip?.code ?? code }),
    ]);
  }
  if (shown.slip && shown.slip.receipt_id === sale) {
    const back = new Map<string, number>();
    for (const r of (await c.query(`select ticket_line_id as line, sum(qty)::int as qty from receipt_lines where tenant_id = $1 and receipt_id = $2 and deleted_at is null group by 1`, [tenant, refund])).rows) back.set(r.line, r.qty);
    await store(c, tenant, shown.slip.id, shown.slip.lines.map((l) => ({ ...l, back: Math.min(l.qty, l.back + (back.get(l.line) ?? 0)) })), refund);
  }
}

// What a till's pull adds to sync_pull's: every branch's slips, so a till can say where one it may not take belongs;
// those that can still be exchanged or ended not long ago, and ones that changed in the last 30 days. Read after
// sync_pull in the same transaction, which holds the writers off, so both are of one moment.
type Pulled = { changes: Record<string, unknown>; next_cursor: number; has_more: boolean };
export async function pullGifts<T extends Pulled>(c: Db, out: T, cursor: number, limit: number): Promise<T> {
  // a restaurant's till is sent none, as it is sent no credit notes
  if (!("credit_notes" in out.changes)) return out;
  const lim = Math.max(Math.min(limit, 1000), 1);
  const rows = (
    await c.query(
      `select to_jsonb(x) as row, x.server_seq::float8 as seq from gift_receipts x
        where x.server_seq > $1 and x.tenant_id = current_tenant_id() and ((x.status = 'open' and x.valid_to > current_date - 90) or x.updated_at > now() - interval '30 days')
        order by x.server_seq limit $2`,
      [cursor, lim],
    )
  ).rows as { row: unknown; seq: number }[];
  const changes = { ...out.changes, gift_receipts: rows.map((r) => r.row) };
  if (!rows.length) return { ...out, changes };
  // where more of anything waits, the next pull starts from the least far of those; else from the furthest seen
  const last = rows[rows.length - 1].seq, more = rows.length >= lim;
  const next = more && out.has_more ? Math.min(last, out.next_cursor) : more ? last : out.has_more ? out.next_cursor : Math.max(last, out.next_cursor);
  return { ...out, changes, next_cursor: next, has_more: out.has_more || more };
}

// A receipt (r) someone is to look at: flagged as it was stored, or a refund whose gift receipt should not have been
// taken. A receipt is never changed once it is stored, so the second is told by its review alone.
export const FLAGGED = `(r.needs_review or exists (select 1 from receipt_reviews g
  where g.tenant_id = r.tenant_id and g.receipt_id = r.id and g.reason = 'gift-receipt-refused' and g.deleted_at is null))`;
