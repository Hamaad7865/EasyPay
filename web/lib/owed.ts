import type { PoolClient } from "pg";
import { ageSql } from "./accounts";

// Who owes the shop what: each customer's bills on account (0114) and their issued invoices (0159) that are not
// settled, together. One reader for Finance > Accounts, its PDF and the Settle panel, so none of them can say a figure
// the others do not. A bill is overdue past the shop's days (settings); an invoice past the day it is due.

export type OwedDoc = {
  kind: "bill" | "invoice";
  id: string;
  number: string;
  day: string; // yyyy-mm-dd
  age: number; // days since then, by the branch's own day
  owed: number; // below nothing it was paid over (bills only)
  overdue: boolean;
  store_id: string;
};

export type Debtor = {
  key: string;
  customer_id: string | null; // an invoice can be for someone who is not one of the shop's customers
  name: string;
  phone: string | null;
  removed: boolean;
  docs: OwedDoc[]; // oldest first
  balance: number;
  overdue: number;
  overdueDocs: number;
  paidOver: number;
};

type Row = { kind: "bill" | "invoice"; id: string; number: string; day: string; age: number; owed: string; overdue: boolean; store_id: string; customer_id: string | null; name: string | null; phone: string | null; removed: boolean | null };

// `customer`: only theirs. The most owed first.
export async function whoOwes(c: PoolClient, tenantId: string, accountDays: number, customer: string | null = null): Promise<Debtor[]> {
  const rows = (
    await c.query(
      `select x.*, cu.phone, cu.deleted_at is not null as removed, coalesce(cu.name, x.buyer) as name
         from (
           select 'bill' as kind, b.id, b.number, b.day::text as day, ${ageSql("b")} as age, account_owed(b) as owed, ${ageSql("b")} > $2 as overdue,
                  b.store_id, b.customer_id, null::text as buyer, b.tenant_id
             from account_bills b
            where b.tenant_id = $1 and b.deleted_at is null and b.customer_id is not null and account_owed(b) <> 0 and ($3::uuid is null or b.customer_id = $3::uuid)
           union all
           select 'invoice', i.id, i.number, i.issued_on::text, invoice_today(i.tenant_id, i.store_id) - i.issued_on, i.total - i.paid,
                  invoice_due(i.issued_on, i.terms, i.due_on) < invoice_today(i.tenant_id, i.store_id),
                  i.store_id, i.customer_id, i.buyer_name, i.tenant_id
             from invoices i
            where i.tenant_id = $1 and i.deleted_at is null and i.status = 'issued' and i.total > i.paid and ($3::uuid is null or i.customer_id = $3::uuid)
         ) x
         left join customers cu on cu.tenant_id = x.tenant_id and cu.id = x.customer_id
        order by x.day, x.number`,
      [tenantId, accountDays, customer],
    )
  ).rows as Row[];
  const by = new Map<string, Debtor>();
  for (const r of rows) {
    const key = r.customer_id ?? "buyer:" + (r.name ?? "").trim().toLowerCase();
    let d = by.get(key);
    if (!d) by.set(key, (d = { key, customer_id: r.customer_id, name: r.name ?? "A customer", phone: r.phone, removed: Boolean(r.removed), docs: [], balance: 0, overdue: 0, overdueDocs: 0, paidOver: 0 }));
    const owed = Number(r.owed);
    d.docs.push({ kind: r.kind, id: r.id, number: r.number, day: r.day, age: Number(r.age), owed, overdue: r.overdue && owed > 0, store_id: r.store_id });
    d.balance += owed;
    if (owed < 0) d.paidOver -= owed;
    else if (r.overdue) {
      d.overdue += owed;
      d.overdueDocs += 1;
    }
  }
  return [...by.values()].sort((a, b) => b.balance - a.balance || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

// the ones with something open: a customer whose bills are only paid over owes nothing
export const owing = (all: Debtor[]) => all.filter((d) => d.balance > 0 || openDocs(d).length > 0);
export const openDocs = (d: Debtor) => d.docs.filter((x) => x.owed > 0);

// what is typed in the page's search: part of a name, or three digits or more of a phone
export function matches(q: string, name: string | null, phone?: string | null): boolean {
  const digits = q.replace(/\D/g, "");
  return !q || (name ?? "").toLowerCase().includes(q.toLowerCase()) || (digits.length >= 3 && (phone ?? "").replace(/\D/g, "").includes(digits));
}

// The figures over the list. `anyInvoice` words the overdue one: a bill is late after the shop's days, an invoice when it is due.
export function sumOwed(list: Debtor[]) {
  return {
    total: list.reduce((a, d) => a + Math.max(0, d.balance), 0),
    overdue: list.reduce((a, d) => a + d.overdue, 0),
    late: list.filter((d) => d.overdue > 0).length,
    anyInvoice: list.some((d) => d.docs.some((x) => x.kind === "invoice")),
  };
}
export const overdueLabel = (days: number, anyInvoice: boolean) => (anyInvoice ? "Overdue" : `Unpaid past ${days} days`);
