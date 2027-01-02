// A shop's credit notes (migration 0109) seen by customer: what each has to spend, a note's own story, whose it is
// and until when it can be spent. The rules are here and the database is asked in plain SQL, as with gift receipts
// (gift-receipts.ts). What issues a note and what spends one stays where it was, in sync_push.
//
// The back office (Credit notes, and a customer's page) and the till API (hello.ts, by way of till-transfers.ts) share
// this file. Every function runs inside its caller's transaction, as the tenant's role, and a refusal is thrown before
// the caller commits.
import { type Db, Refusal, type Who } from "./stock-between";

const refuse = (code: string): never => {
  throw new Refusal(code);
};

// Days before its end that a note is "ending soon".
export const SOON = 30;

// Today where the shop is ($n its time zone): a note can be spent on its last day.
const today = (n: number) => `(now() at time zone $${n})::date`;
// A note that can be spent: open, something left on it, inside its date.
export const spendable = (n: string, day: string) => `${n}.status = 'open' and ${n}.balance > 0 and (${n}.valid_to is null or ${n}.valid_to >= ${day})`;

export type Holder = {
  customer_id: string | null; // null: the notes that name nobody
  name: string | null;
  phone: string | null;
  removed: boolean;
  notes: number;
  credit: number;
  ends: string | null; // the day the first of them ends
  ending: number; // of the credit, what ends within SOON days
  since: string; // when the oldest was issued
};

// Who has credit to spend, the most first; the notes with no name together, last.
export async function whoHasCredit(c: Db, tenant: string, tz: string): Promise<Holder[]> {
  const rows = (
    await c.query(
      `select n.customer_id, cu.name, cu.phone, coalesce(cu.deleted_at is not null, false) as removed, count(*)::int as notes, sum(n.balance)::bigint as credit,
              min(n.valid_to)::text as ends, coalesce(sum(n.balance) filter (where n.valid_to <= ${today(2)} + $3::int), 0)::bigint as ending, min(n.created_at) as since
         from credit_notes n left join customers cu on cu.tenant_id = n.tenant_id and cu.id = n.customer_id
        where n.tenant_id = $1 and n.deleted_at is null and ${spendable("n", today(2))}
        group by n.customer_id, cu.name, cu.phone, cu.deleted_at
        order by n.customer_id is null, sum(n.balance) desc, lower(cu.name)`,
      [tenant, tz, SOON],
    )
  ).rows;
  return rows.map((r) => ({ ...r, credit: Number(r.credit), ending: Number(r.ending) }));
}

export type HeldNote = { id: string; number: string; amount: number; balance: number; valid_to: string | null; status: "open" | "used" | "void"; created_at: string; spendable: boolean };

// One customer's notes: those to spend first, the one that ends first before the others; then the closed ones.
export async function notesOf(c: Db, tenant: string, tz: string, customer: string): Promise<HeldNote[]> {
  const rows = (
    await c.query(
      `select n.id, n.number, n.amount, n.balance, n.valid_to::text as valid_to, n.status, n.created_at, (${spendable("n", today(3))}) as spendable
         from credit_notes n where n.tenant_id = $1 and n.customer_id = $2 and n.deleted_at is null
        order by (${spendable("n", today(3))}) desc, case when ${spendable("n", today(3))} then n.valid_to end nulls last, n.created_at desc limit 100`,
      [tenant, customer, tz],
    )
  ).rows;
  return rows.map((r) => ({ ...r, amount: Number(r.amount), balance: Number(r.balance) }));
}

export type Story = {
  id: string; number: string; amount: number; balance: number; valid_to: string | null; status: "open" | "used" | "void"; expired: boolean; created_at: string;
  branch: string; store_id: string; issued_by: string | null; customer_id: string | null; customer: string | null; phone: string | null;
  refund_no: string | null; receipt_no: string | null; deposit_no: string | null;
  void_reason: string | null; voided_at: string | null; voided_by: string | null;
  // the sales it paid for, oldest first
  spends: { id: string; number: string; at: string; amount: number; total: number; branch: string; store_id: string; cashier: string | null }[];
};

// One note: where it came from, each sale it paid for, and how it ended.
export async function storyOf(c: Db, tenant: string, tz: string, id: string): Promise<Story | null> {
  const n = (
    await c.query(
      `select n.id, n.number, n.amount, n.balance, n.valid_to::text as valid_to, n.status, n.created_at, n.customer_id, n.store_id, n.void_reason, n.voided_at,
              coalesce(n.status = 'open' and n.valid_to < ${today(3)}, false) as expired,
              st.name as branch, e.name as issued_by, v.name as voided_by, cu.name as customer, cu.phone,
              r.number as refund_no, o.number as receipt_no, dp.number as deposit_no
         from credit_notes n
         join stores st on st.tenant_id = n.tenant_id and st.id = n.store_id
         left join employees e on e.tenant_id = n.tenant_id and e.id = n.issued_by
         left join employees v on v.tenant_id = n.tenant_id and v.id = n.voided_by
         left join customers cu on cu.tenant_id = n.tenant_id and cu.id = n.customer_id
         left join receipts r on r.tenant_id = n.tenant_id and r.id = n.refund_id
         left join receipts o on o.tenant_id = r.tenant_id and o.id = r.refund_of
         left join deposits dp on dp.tenant_id = n.tenant_id and dp.id = n.deposit_id
        where n.tenant_id = $1 and n.id = $2 and n.deleted_at is null`,
      [tenant, id, tz],
    )
  ).rows[0];
  if (!n) return null;
  const spends = (
    await c.query(
      `select s.id, s.number, coalesce(s.device_time, s.created_at) as at, p.amount, s.total, st.name as branch, s.store_id, e.name as cashier
         from receipt_payments p
         join payment_types pt on pt.tenant_id = p.tenant_id and pt.id = p.payment_type_id and pt.kind = 'credit_note'
         join receipts s on s.tenant_id = p.tenant_id and s.id = p.receipt_id and s.type = 'sale' and s.deleted_at is null
         join stores st on st.tenant_id = s.tenant_id and st.id = s.store_id
         left join employees e on e.tenant_id = s.tenant_id and e.id = s.employee_id
        where p.tenant_id = $1 and p.reference = $2 order by 3, s.number`,
      [tenant, n.number],
    )
  ).rows;
  return { ...n, amount: Number(n.amount), balance: Number(n.balance), spends: spends.map((s) => ({ ...s, amount: Number(s.amount), total: Number(s.total) })) };
}

const held = async (c: Db, tenant: string, id: string): Promise<{ status: string; customer_id: string | null; left: boolean }> =>
  (await c.query(`select status, customer_id, balance > 0 as left from credit_notes where id = $1 and tenant_id = $2 and deleted_at is null for update`, [id, tenant])).rows[0] ?? refuse("bad-note");

// Whose note it is. A till gives a name to one that has none; only the back office (change) gives one to somebody
// else, or takes the name off. It moves no money: the note is still spent by its number.
export async function nameNote(c: Db, who: Who, id: string, customer: string | null, change = false): Promise<void> {
  const was = await held(c, who.tenant, id);
  if (was.customer_id === customer) return;
  if (was.customer_id && !change) refuse("note-named");
  if (customer && !(await c.query(`select 1 from customers where id = $1 and tenant_id = $2 and deleted_at is null`, [customer, who.tenant])).rows.length) refuse("bad-customer");
  await c.query(`update credit_notes set customer_id = $3 where id = $1 and tenant_id = $2`, [id, who.tenant, customer]);
}

// The note's last day, null for none. One that ended can be given more time; one used up or cancelled is over.
export async function endNote(c: Db, who: Who, id: string, validTo: string | null, tz: string): Promise<void> {
  const was = await held(c, who.tenant, id);
  if (was.status !== "open" || !was.left) refuse("note-closed");
  if (validTo) {
    const ok = (await c.query(`select $1::date >= ${today(2)} and $1::date <= ${today(2)} + interval '10 years' as ok`, [validTo, tz])).rows[0].ok;
    if (!ok) refuse("bad-day");
  }
  await c.query(`update credit_notes set valid_to = $3::date where id = $1 and tenant_id = $2`, [id, who.tenant, validTo]);
}
