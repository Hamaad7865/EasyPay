import type { PoolClient } from "pg";
import type { TenantContext } from "./tenant";
import { Refused } from "./action";
import { invoiceMethod, spread, type Ticked } from "./settle-split";

// A customer's account settled in the back office (the owner, 2026-12-30), after Carfectionist's Settle panel: money
// received outside a till (a bank transfer, a cheque, cash handed to the owner) put on the bills and invoices ticked.
// The rules are here and not in the database (the owner's rule, 2026-12-06).
//
// It is the same account_payments row a till writes (push_account_pay, 0114), of no till and no shift: so it is in the
// Sales journal and on the statement the day it is recorded, and in no till's drawer or day closing. An invoice is paid
// through its own payment (invoice_pay, 0159). All of it happens or none does.

export type Settle = {
  payment: string; // the payment's id, made with the form: the same form sent twice is recorded once
  customer: string;
  ticked: Ticked[]; // with what the form said each owed
  amount: number;
  type: string; // one of the shop's payment types
  reference: string;
  store: string | null; // the branch the back office is on; null: that of the oldest bill
};
export type Settled = { replayed: boolean; number: string | null; amount: number; papers: number; left: number };

const CHANGED = "What this customer owes has changed since you opened this. This payment was not recorded. Look at the figures again.";
// money that stands for something else is no way to pay an account (as push_account_pay)
export const REAL_KINDS = ["cash", "card", "wallet", "qr", "other"];

export async function settleAccount(c: PoolClient, ctx: Pick<TenantContext, "tenantId" | "employeeId">, a: Settle): Promise<Settled> {
  const t = ctx.tenantId;
  // one at a time for the business: the numbers follow each other, and a form sent twice waits for its first
  await c.query(`select pg_advisory_xact_lock(hashtextextended('settle:' || $1::text, 0))`, [t]);
  const was = (await c.query(`select number, amount from account_payments where tenant_id = $1 and id = $2`, [t, a.payment])).rows[0];
  if (was) return { replayed: true, number: was.number, amount: Number(was.amount), papers: 0, left: 0 };

  if (a.ticked.length === 0) throw new Refused("Tick at least one bill to settle.");
  const billIds = a.ticked.filter((x) => x.kind === "bill").map((x) => x.id);
  const invIds = a.ticked.filter((x) => x.kind === "invoice").map((x) => x.id);
  const may = (await c.query(`select has_perm($1, 'payment.take') as bills, has_perm($1, 'invoices.manage') as invoices`, [ctx.employeeId])).rows[0] as { bills: boolean; invoices: boolean };
  if (billIds.length && !may.bills) throw new Refused("Your role cannot take payments. The owner can tick Take payment under Roles and permissions.");
  if (invIds.length && !may.invoices) throw new Refused("Your role cannot record payments on invoices. The owner can tick it under Roles and permissions.");
  const type = (await c.query(`select id, name, kind from payment_types where tenant_id = $1 and id = $2 and deleted_at is null and is_active and kind = any($3)`, [t, a.type, REAL_KINDS])).rows[0] as
    | { id: string; name: string; kind: string }
    | undefined;
  if (!type) throw new Refused("Say how it was paid.");

  // held in a fixed order, as a till's payment holds them; then read against what the form showed
  type Held = { id: string; number: string; day: string; owed: number; store_id: string };
  const read = (r: { rows: unknown[] }) => (r.rows as (Omit<Held, "owed"> & { owed: string })[]).map((x): Held => ({ ...x, owed: Number(x.owed) }));
  const bills = billIds.length
    ? read(await c.query(
        `select b.id, b.number, b.day::text as day, account_owed(b) as owed, b.store_id from account_bills b
          where b.tenant_id = $1 and b.customer_id = $2 and b.id = any($3::uuid[]) and b.deleted_at is null order by b.id::text for update`, [t, a.customer, billIds]))
    : [];
  const invoices = invIds.length
    ? read(await c.query(
        `select i.id, i.number, i.issued_on::text as day, i.total - i.paid as owed, i.store_id from invoices i
          where i.tenant_id = $1 and i.customer_id = $2 and i.id = any($3::uuid[]) and i.status = 'issued' and i.deleted_at is null order by i.id::text for update`, [t, a.customer, invIds]))
    : [];
  const held = [...bills.map((x) => ({ ...x, kind: "bill" as const })), ...invoices.map((x) => ({ ...x, kind: "invoice" as const }))];
  if (held.length !== a.ticked.length || held.some((x) => a.ticked.find((k) => k.kind === x.kind && k.id === x.id)?.owed !== x.owed)) throw new Refused(CHANGED);

  const total = held.reduce((s, x) => s + x.owed, 0);
  if (!(a.amount > 0)) throw new Refused("Type the amount received, in rupees.");
  if (a.amount > total) throw new Refused("That is more than the bills you ticked still owe. Tick more bills, or type less.");
  held.sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : x.number < y.number ? -1 : 1));
  const parts = spread(held, a.amount);

  const onBills = parts.filter((x) => x.kind === "bill");
  let number: string | null = null;
  if (onBills.length) {
    const store = a.store ?? onBills[0].store_id;
    const code = (await c.query(`select code from stores where tenant_id = $1 and id = $2`, [t, store])).rows[0]?.code as string | undefined;
    // <branch>-BO-A000001: the back office's own numbers beside each till's (<branch>-<till>-A000001)
    const prefix = `${code || "S"}-BO-A`;
    const last = (await c.query(`select coalesce(max(substr(number, $3)::bigint), 0) as n from account_payments where tenant_id = $1 and device_id is null and left(number, $3 - 1) = $2 and substr(number, $3) ~ '^[0-9]{1,12}$'`, [t, prefix, prefix.length + 1])).rows[0].n;
    number = prefix + String(Number(last) + 1).padStart(6, "0");
    await c.query(
      `insert into account_payments (id, tenant_id, store_id, device_id, shift_id, employee_id, customer_id, number, payment_type_id, amount, reference, device_time)
       values ($1, $2, $3, null, null, $4, $5, $6, $7, $8, nullif($9, ''), now())`,
      [a.payment, t, store, ctx.employeeId, a.customer, number, type.id, onBills.reduce((s, x) => s + x.take, 0), a.reference],
    );
    for (const x of onBills) {
      await c.query(`insert into account_payment_lines (tenant_id, account_payment_id, bill_id, amount) values ($1, $2, $3, $4)`, [t, a.payment, x.id, x.take]);
      await c.query(`update account_bills set paid = paid + $3 where tenant_id = $1 and id = $2`, [t, x.id, x.take]);
    }
  }
  for (const x of parts.filter((p) => p.kind === "invoice")) {
    await c.query(`select invoice_pay($1, $2, $3, invoice_today($1, $4), $5, $6, $7)`, [t, ctx.employeeId, x.id, x.store_id, x.take, invoiceMethod(type.kind, type.name), a.reference]);
  }
  return { replayed: false, number, amount: a.amount, papers: parts.length, left: total - a.amount };
}
