import type { PoolClient } from "pg";
import type { Doc, Input, Line, Money, Without } from "@/lib/journal";
import { METHOD_WORDS } from "@/lib/invoice-money";

// The database half of the sales journal (lib/journal.ts): one period's sales
// and refunds, the money that came in on them, and the money paid in the
// period on sales made before it (customer accounts, 0114). Days are the
// store's; a receipt counts as a report counts it (receipt_revenue: a double
// payment does not).

// the built-in kinds: no money taken at the counter
const WITHOUT = ["exchange", "credit_note", "deposit", "account"];

const DOCS = `
  select v.id, v.number, v.type, v.total, v.tax_total, v.refund_of,
         (coalesce(v.device_time, v.created_at) at time zone st.timezone)::date::text as day,
         (extract(hour from coalesce(v.device_time, v.created_at) at time zone st.timezone) * 60
          + extract(minute from coalesce(v.device_time, v.created_at) at time zone st.timezone))::int as minute,
         v.device_id as device, e.name as employee, t.customer_id, o.name as method
    from receipt_revenue v
    join stores st on st.tenant_id = v.tenant_id and st.id = v.store_id
    left join tickets t on t.tenant_id = v.tenant_id and t.id = v.ticket_id
    left join employees e on e.tenant_id = v.tenant_id and e.id = v.employee_id
    left join lateral (select d.name from dining_options d where d.tenant_id = v.tenant_id
                        and d.id = coalesce(t.dining_option_id, (select x.id from dining_options x where x.tenant_id = v.tenant_id and x.is_default and x.deleted_at is null limit 1))) o on true
   where v.tenant_id = $1 and v.counts_as_sale`;

// issued invoices (0159): the day it is dated, the time it was issued on the branch's clock, who issued it
const INVOICES = `
  select i.id, i.number, i.total, i.tax_total, i.issued_on::text as day, i.customer_id, e.name as employee,
         coalesce((extract(hour from i.issued_at at time zone st.timezone) * 60 + extract(minute from i.issued_at at time zone st.timezone))::int, 0) as minute
    from invoices i
    join stores st on st.tenant_id = i.tenant_id and st.id = i.store_id
    left join employees e on e.tenant_id = i.tenant_id and e.id = i.issued_by
   where i.tenant_id = $1 and i.status = 'issued' and i.deleted_at is null`;
type InvRow = { id: string; number: string; total: string; tax_total: string; day: string; customer_id: string | null; employee: string | null; minute: number };

type DocRow = { id: string; number: string; type: "sale" | "refund"; total: string; tax_total: string; refund_of: string | null; day: string; minute: number; device: string | null; employee: string | null; customer_id: string | null; method: string | null };

export type DepositRef = { id: string; number: string; customer: string | null; status: string; taken: number; back: number };

export type JournalData = Omit<Input, "filters" | "shopLabel"> & {
  // account payments in the period on a sale the server does not hold: money, left out of every figure, and said
  unplaced: number;
  // a shop's deposits (0113): money too, but not a sale until the goods are collected
  // list: each deposit that took or gave back money in the days, with what it was
  deposits: { taken: number; back: number; list: DepositRef[] };
  facets: { users: string[]; items: string[] };
};

// `store`: the branch picked (lib/branch.ts), or null for every branch. `till`: the till picked (lib/tills.ts), for the deposits: buildJournal
// holds the sales to it, as it does to its other filters.
export async function journalData(c: PoolClient, tenantId: string, from: string, to: string, shop: boolean, store: string | null = null, till: string | null = null): Promise<JournalData> {
  const toDoc = (r: DocRow, inPeriod: boolean): Doc => ({
    id: r.id, number: r.number, type: r.type, total: Number(r.total), tax: Number(r.tax_total), day: r.day, minute: r.minute,
    device: r.device, employee: r.employee, customer: r.customer_id, method: shop ? null : (r.method ?? "Not set"), inPeriod,
  });
  const own = (await c.query(`${DOCS} and (coalesce(v.device_time, v.created_at) at time zone st.timezone)::date between $2::date and $3::date and ($4::uuid is null or v.store_id = $4::uuid)`, [tenantId, from, to, store])).rows as DocRow[];
  const ids = own.map((r) => r.id);
  const refundOf = new Map(own.filter((r) => r.refund_of).map((r) => [r.id, r.refund_of as string]));

  // money paid in the period on accounts: a line per sale it went on
  const lines = (
    await c.query(
      `select l.bill_id, l.amount, pt.name as method, e.name as by
         from account_payment_lines l
         join account_payments q on q.tenant_id = l.tenant_id and q.id = l.account_payment_id
         join stores st on st.tenant_id = q.tenant_id and st.id = q.store_id
         left join payment_types pt on pt.tenant_id = q.tenant_id and pt.id = q.payment_type_id
         left join employees e on e.tenant_id = q.tenant_id and e.id = q.employee_id
        where l.tenant_id = $1 and (q.device_time at time zone st.timezone)::date between $2::date and $3::date
          and ($4::uuid is null or q.store_id = $4::uuid)`,
      [tenantId, from, to, store],
    )
  ).rows as { bill_id: string; amount: string; method: string | null; by: string | null }[];
  const inPeriod = new Set(ids);
  const strangerIds = [...new Set(lines.map((l) => l.bill_id).filter((b) => !inPeriod.has(b)))];
  const strangers = strangerIds.length ? ((await c.query(`${DOCS} and v.id = any($2::uuid[]) and v.type = 'sale'`, [tenantId, strangerIds])).rows as DocRow[]) : [];
  const docs = [...own.map((r) => toDoc(r, true)), ...strangers.map((r) => toDoc(r, false))];

  // Invoices (0159), as a sale put on account: sold the day the invoice is dated, all of it owed then, and money
  // the day each payment is received (a cancelled one never was). An invoice issued before the period and paid in
  // it is an earlier sale, as an account's bill is. None of it went through a till.
  const invPays = (
    await c.query(
      `select p.invoice_id as doc, p.amount, p.method, e.name as by
         from invoice_payments p
         join invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id and i.status = 'issued' and i.deleted_at is null
         left join employees e on e.tenant_id = p.tenant_id and e.id = p.employee_id
        where p.tenant_id = $1 and p.cancelled_at is null and p.paid_on between $2::date and $3::date
          and ($4::uuid is null or i.store_id = $4::uuid)`,
      [tenantId, from, to, store],
    )
  ).rows as { doc: string; amount: string; method: string; by: string | null }[];
  const invOwn = (await c.query(`${INVOICES} and i.issued_on between $2::date and $3::date and ($4::uuid is null or i.store_id = $4::uuid)`, [tenantId, from, to, store])).rows as InvRow[];
  const invIn = new Set(invOwn.map((r) => r.id));
  const invEarlierIds = [...new Set(invPays.map((p) => p.doc).filter((d) => !invIn.has(d)))];
  const invEarlier = invEarlierIds.length ? ((await c.query(`${INVOICES} and i.id = any($2::uuid[])`, [tenantId, invEarlierIds])).rows as InvRow[]) : [];
  const invDoc = (r: InvRow, inPeriod: boolean): Doc => ({
    id: r.id, number: r.number, type: "sale", total: Number(r.total), tax: Number(r.tax_total), day: r.day, minute: r.minute,
    device: null, employee: r.employee, customer: r.customer_id, method: "Invoices", inPeriod, kind: "invoice",
  });
  docs.push(...invOwn.map((r) => invDoc(r, true)), ...invEarlier.map((r) => invDoc(r, false)));
  const held = new Set(docs.map((d) => d.id));
  const allIds = docs.map((d) => d.id);

  const signOf = new Map(own.map((r) => [r.id, r.type === "refund" ? -1 : 1]));
  const pays = ids.length
    ? ((
        await c.query(
          `select p.receipt_id as doc, pt.kind, pt.name, sum(p.amount) as amount, r.type, e.name as by
             from receipt_payments_effective p
             join receipts r on r.tenant_id = p.tenant_id and r.id = p.receipt_id
             left join payment_types pt on pt.tenant_id = p.tenant_id and pt.id = p.payment_type_id
             left join employees e on e.tenant_id = r.tenant_id and e.id = r.employee_id
            where p.tenant_id = $1 and p.receipt_id = any($2::uuid[])
            group by p.receipt_id, pt.kind, pt.name, r.type, e.name`,
          [tenantId, ids],
        )
      ).rows as { doc: string; kind: string | null; name: string | null; amount: string; type: string; by: string | null }[])
    : [];
  const money: Money[] = [];
  const without: Without[] = [];
  for (const p of pays) {
    const amount = Number(p.amount);
    if (p.kind && WITHOUT.includes(p.kind)) {
      without.push({ doc: p.doc, kind: p.kind as Without["kind"], amount, bill: p.kind === "account" && p.type === "refund" ? (refundOf.get(p.doc) ?? null) : undefined });
    } else {
      money.push({ doc: p.doc, method: p.name ?? "Unknown", amount: (signOf.get(p.doc) ?? 1) * amount, by: p.by, account: false });
    }
  }
  let unplaced = 0;
  for (const l of lines) {
    if (!held.has(l.bill_id)) {
      unplaced += Number(l.amount);
      continue;
    }
    money.push({ doc: l.bill_id, method: l.method ?? "Unknown", amount: Number(l.amount), by: l.by, account: true });
  }
  for (const r of invOwn) without.push({ doc: r.id, kind: "account", amount: Number(r.total) });
  for (const p of invPays) money.push({ doc: p.doc, method: METHOD_WORDS[p.method]?.en ?? "Other", amount: Number(p.amount), by: p.by, account: true });

  // each sale's lines, with its share of the sale's discount, and the VAT on it: weights for the split
  const rows = allIds.length
    ? ((
        await c.query(
          `select rl.receipt_id as doc, rl.name_snapshot as name, cat.name as category, rl.qty, x.net, (b.base - x.net) as discount,
                  coalesce((select json_agg(json_build_object('name', t.name_snapshot, 'rate', t.rate_bp, 'type', t.type) order by t.name_snapshot)
                              from receipt_line_taxes t where t.tenant_id = rl.tenant_id and t.receipt_line_id = rl.id), '[]'::json) as taxes
             from receipt_lines rl
             join receipts r on r.tenant_id = rl.tenant_id and r.id = rl.receipt_id
             left join ticket_lines tl on tl.tenant_id = rl.tenant_id and tl.id = rl.ticket_line_id
             left join items it on it.tenant_id = rl.tenant_id and it.id = tl.item_id
             left join categories cat on cat.tenant_id = rl.tenant_id and cat.id = it.category_id
             cross join lateral (select (line_amount(rl.unit_price, rl.qty) + coalesce((select sum(m.price) from receipt_line_modifiers m
                                           where m.tenant_id = rl.tenant_id and m.receipt_line_id = rl.id), 0))::bigint as base) b
             cross join lateral (select b.base - case when r.subtotal > 0 then r.discount_total * b.base / r.subtotal else 0 end as net) x
            where rl.tenant_id = $1 and rl.receipt_id = any($2::uuid[])
            order by rl.receipt_id, rl.id`,
          [tenantId, allIds],
        )
      ).rows as { doc: string; name: string; category: string | null; qty: number; net: string; discount: string; taxes: { name: string; rate: number; type: string }[] }[])
    : [];
  // an invoice's lines, with their share of its discount, the same way
  const invIds = [...invOwn, ...invEarlier].map((r) => r.id);
  if (invIds.length) {
    rows.push(
      ...((
        await c.query(
          `select l.invoice_id as doc, l.name, cat.name as category, l.qty, x.net, (b.base - x.net) as discount,
                  coalesce((select json_agg(json_build_object('name', t->>'name', 'rate', (t->>'rate_bp')::int, 'type', t->>'type') order by t->>'name')
                              from jsonb_array_elements(l.taxes) t), '[]'::json) as taxes
             from invoice_lines l
             join invoices i on i.tenant_id = l.tenant_id and i.id = l.invoice_id
             left join items it on it.tenant_id = l.tenant_id and it.id = l.item_id
             left join categories cat on cat.tenant_id = l.tenant_id and cat.id = it.category_id
             cross join lateral (select line_amount(l.unit_price, l.qty)::bigint as base) b
             cross join lateral (select b.base - case when i.subtotal > 0 then i.discount_total * b.base / i.subtotal else 0 end as net) x
            where l.tenant_id = $1 and l.invoice_id = any($2::uuid[]) and l.kind = 'line'
            order by l.invoice_id, l.pos`,
          [tenantId, invIds],
        )
      ).rows as typeof rows),
    );
  }
  const out: Line[] = rows.map((r) => {
    const net = Math.max(0, Number(r.net));
    let added = 0, inside = 0;
    for (const t of r.taxes) {
      if (t.type === "added") added += Math.round((net * t.rate) / 10000);
      else inside += Math.round((net * t.rate) / (10000 + t.rate));
    }
    const rate = r.taxes.length ? r.taxes.map((t) => `${t.name} ${t.rate / 100}%`).join(" + ") : "No tax";
    // the same tax as the Taxes card's Label and Rate
    const rateName = r.taxes.length ? r.taxes.map((t) => t.name).join(" + ") : "No tax";
    const ratePct = r.taxes.length ? r.taxes.map((t) => `${t.rate / 100}%`).join(" + ") : "";
    return { doc: r.doc, name: r.name, category: r.category, qty: Number(r.qty), excl: net - inside, tax: added + inside, rate, discount: Math.max(0, Number(r.discount)), rateName, ratePct };
  });

  const customerIds = [...new Set(docs.map((d) => d.customer).filter((x): x is string => !!x))];
  const customers = new Map<string, string>(
    customerIds.length ? (await c.query(`select id, name from customers where tenant_id = $1 and id = any($2::uuid[])`, [tenantId, customerIds])).rows.map((r) => [r.id as string, r.name as string]) : [],
  );
  const dep = shop
    ? ((
        await c.query(
          `select coalesce(sum(q.amount) filter (where q.kind = 'in'), 0) as taken, coalesce(-sum(q.amount) filter (where q.kind = 'back'), 0) as back
             from deposit_payments q join deposits d on d.tenant_id = q.tenant_id and d.id = q.deposit_id
             join stores st on st.tenant_id = d.tenant_id and st.id = d.store_id
            where q.tenant_id = $1 and (q.device_time at time zone st.timezone)::date between $2::date and $3::date
              and ($4::uuid is null or d.store_id = $4::uuid)
              and ($5::uuid is null or coalesce(q.device_id, d.device_id) = $5::uuid)`,
          [tenantId, from, to, store, till],
        )
      ).rows[0] as { taken: string; back: string })
    : { taken: "0", back: "0" };
  const depList = shop
    ? ((
        await c.query(
          `select d.id, d.number, cu.name as customer, d.status,
                  coalesce(sum(q.amount) filter (where q.kind = 'in'), 0) as taken, coalesce(-sum(q.amount) filter (where q.kind = 'back'), 0) as back
             from deposit_payments q join deposits d on d.tenant_id = q.tenant_id and d.id = q.deposit_id
             join stores st on st.tenant_id = d.tenant_id and st.id = d.store_id
             left join customers cu on cu.tenant_id = d.tenant_id and cu.id = d.customer_id
            where q.tenant_id = $1 and (q.device_time at time zone st.timezone)::date between $2::date and $3::date
              and ($4::uuid is null or d.store_id = $4::uuid)
              and ($5::uuid is null or coalesce(q.device_id, d.device_id) = $5::uuid)
            group by d.id, d.number, cu.name, d.status
            order by d.number
            limit 200`,
          [tenantId, from, to, store, till],
        )
      ).rows as { id: string; number: string; customer: string | null; status: string; taken: string; back: string }[]).map((r) => ({ ...r, taken: Number(r.taken), back: Number(r.back) }))
    : [];
  // the choices of the filters: from the period's own sales, whatever is picked
  const sorted = (s: Iterable<string>) => [...new Set(s)].sort((a, b) => a.localeCompare(b));
  const facets = {
    users: sorted([...own.map((r) => r.employee ?? "Not recorded"), ...invOwn.map((r) => r.employee ?? "Not recorded")]),
    items: sorted(out.filter((l) => inPeriod.has(l.doc) || invIn.has(l.doc)).map((l) => l.name)),
  };
  return { from, to, docs, lines: out, money, without, customers, unplaced, deposits: { taken: Number(dep.taken), back: Number(dep.back), list: depList }, facets };
}
