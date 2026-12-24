import { Percent } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { money } from "@/lib/settings";
import { args, filters, fmtDay, RECEIPTS, reportStart } from "@/lib/report";
import { pickedOf } from "@/lib/branch";
import { Empty, PageHead, type Search } from "../../ui";
import { ReportFilters, Stat } from "../parts";
import { BranchPicker } from "../../branch-picker";
import { TillPicker } from "../../till-picker";

type Row = { name: string; rate_bp: number; type: string; receipts: number; invoices?: number; amount: string; tax: string };

// Each line's share of the bill's discount comes off before the tax is worked
// out, the same way the till and the server do it for the receipt.
const SQL = `
  with r as (${RECEIPTS}),
  l as (
    select r.id as receipt_id, r.sign, rl.id as line_id, r.subtotal, r.discount_total,
           (line_amount(rl.unit_price, rl.qty) + coalesce((select sum(m.price) from receipt_line_modifiers m
              where m.tenant_id = $1 and m.receipt_line_id = rl.id), 0))::bigint as base
      from r join receipt_lines rl on rl.tenant_id = $1 and rl.receipt_id = r.id
  ),
  x as (select l.*, l.base - case when l.subtotal > 0 then l.discount_total * l.base / l.subtotal else 0 end as net from l)
  select coalesce(t.name_snapshot, 'No tax set') as name, coalesce(t.rate_bp, 0)::int as rate_bp, coalesce(t.type, 'included') as type,
         count(distinct x.receipt_id)::int as receipts,
         coalesce(sum(x.sign * x.net), 0)::bigint as amount,
         coalesce(sum(x.sign * case when t.rate_bp is null then 0
                when t.type = 'added' then (x.net * t.rate_bp + 5000) / 10000
                else (x.net * t.rate_bp + (10000 + t.rate_bp) / 2) / (10000 + t.rate_bp) end), 0)::bigint as tax
    from x left join receipt_line_taxes t on t.tenant_id = $1 and t.receipt_line_id = x.line_id
   where ($9::uuid is null or t.tax_id = $9::uuid)
   group by 1, 2, 3 order by 2 desc, 1`;

// Invoices (0159) issued in the days, the day they are dated: the same sum line by line, after each line's share
// of the invoice's discount. Not a refund, and no order type; $4 is who issued it. Nor was it rung up on a till: with one picked ($8) there are none.
const INVOICES = `
  with x as (
    select i.id as invoice_id, l.taxes, l.base - case when i.subtotal > 0 then i.discount_total * l.base / i.subtotal else 0 end as net
      from invoices i
      cross join lateral (select l.taxes, line_amount(l.unit_price, l.qty)::bigint as base
                            from invoice_lines l where l.tenant_id = i.tenant_id and l.invoice_id = i.id and l.kind = 'line') l
     where i.tenant_id = $1 and i.status = 'issued' and i.deleted_at is null and i.issued_on between $2::date and $3::date
       and ($4::uuid is null or i.issued_by = $4::uuid) and $5::uuid is null and $6::text <> 'refund'
       and ($7::uuid is null or i.store_id = $7::uuid) and $8::uuid is null
  )
  select coalesce(t->>'name', 'No tax set') as name, coalesce((t->>'rate_bp')::int, 0)::int as rate_bp, coalesce(t->>'type', 'included') as type,
         count(distinct x.invoice_id)::int as invoices,
         coalesce(sum(x.net), 0)::bigint as amount,
         coalesce(sum(case when t is null then 0
                when t->>'type' = 'added' then (x.net * (t->>'rate_bp')::int + 5000) / 10000
                else (x.net * (t->>'rate_bp')::int + (10000 + (t->>'rate_bp')::int) / 2) / (10000 + (t->>'rate_bp')::int) end), 0)::bigint as tax
    from x left join lateral jsonb_array_elements(x.taxes) t on true
   where ($9::uuid is null or (t->>'tax_id')::uuid = $9::uuid)
   group by 1, 2, 3`;

export default async function TaxReport({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  // what a shop calls its prices: it has no menu
  const shop = ctx.mode === "retail";
  const prices = shop ? "Prices" : "Menu prices";
  const d = await readTenant(ctx, async (c) => {
    const { l, ok, s } = await reportStart(c, ctx.tenantId, ctx.employeeId);
    const f = { ...filters(sp, l.tz, (await pickedOf(l.stores))?.id ?? null, l.tills), kind: "all" as const };
    if (!ok) return { l, f, ok: false as const };
    const rows = (await c.query(SQL, [...args(ctx.tenantId, f), f.tax])).rows as Row[];
    // and the invoices of the same days, on the same rows
    for (const v of (await c.query(INVOICES, [...args(ctx.tenantId, f), f.tax])).rows as (Row & { invoices: number })[]) {
      const same = rows.find((r) => r.name === v.name && r.rate_bp === v.rate_bp && r.type === v.type);
      if (same) {
        same.amount = String(Number(same.amount) + Number(v.amount));
        same.tax = String(Number(same.tax) + Number(v.tax));
        same.invoices = v.invoices;
      } else rows.push({ ...v, receipts: 0 });
    }
    const t = (await c.query(`select name, brn, vat_number from tenants where id = $1`, [ctx.tenantId])).rows[0] as { name: string; brn: string | null; vat_number: string | null };
    return { l, f, ok: true as const, s, rows, t };
  });
  const head = (
    <PageHead title="Tax" lede="Sales and the VAT in them, split by tax type: what the VAT return asks for. Refunds are taken off; invoices count the day they are dated.">
      <BranchPicker all={d.l.stores} picked={d.f.store} />
      <TillPicker all={d.l.tills} branches={d.l.stores} store={d.f.store} picked={d.f.till} />
    </PageHead>
  );
  if (!d.ok) return <div>{head}<div className="note warn">Your role does not include seeing reports.</div></div>;
  const m = (v: string | number) => money(Number(v), 2);
  const rows = d.rows.map((r) => {
    const amount = Number(r.amount), tax = Number(r.tax);
    return { ...r, excl: r.type === "added" ? amount : amount - tax, tax, incl: r.type === "added" ? amount + tax : amount };
  });
  const sum = (k: "excl" | "tax" | "incl") => rows.reduce((a, r) => a + r[k], 0);
  // a column for invoices only when there were some
  const invoices = rows.some((r) => (r.invoices ?? 0) > 0);
  return (
    <div>
      {head}
      <ReportFilters path="/backoffice/reports/tax" f={d.f} l={d.l} show={["tax"]} />
      {d.f.till && <p className="muted">What was sold on this till. Invoices are made in the back office, not on a till: All tills counts them.</p>}
      {rows.length === 0 ? (
        <Empty icon={Percent} title="No sales in these days">Pick other dates.</Empty>
      ) : (
        <>
          <p className="muted">
            {d.t.name}{d.t.brn ? ` · BRN ${d.t.brn}` : ""}{d.t.vat_number ? ` · VAT ${d.t.vat_number}` : ""} · {fmtDay(d.f.from)} to {fmtDay(d.f.to)}
          </p>
          <div className="stats">
            <Stat label="Sales excluding VAT" value={m(sum("excl"))} />
            <Stat label="VAT" value={m(sum("tax"))} />
            <Stat label="Sales including VAT" value={m(sum("incl"))} />
            <Stat label="Tax types" value={String(rows.length)} />
          </div>
          <table>
            <thead>
              <tr><th>VAT type</th><th className="num">Rate</th><th>{prices}</th><th className="num">Receipts</th>{invoices && <th className="num">Invoices</th>}<th className="num">Excluding VAT</th><th className="num">VAT</th><th className="num">Including VAT</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="strong">{r.name === "No tax set" ? <span className="badge amber">No tax set on the {shop ? "product" : "item"}</span> : r.name}</td>
                  <td className="num">{(r.rate_bp / 100).toString()}%</td>
                  <td>{r.rate_bp === 0 ? <span className="muted">No VAT charged</span> : r.type === "added" ? "VAT added on top" : "VAT included"}</td>
                  <td className="num">{r.receipts}</td>
                  {invoices && <td className="num">{r.invoices ?? 0}</td>}
                  <td className="num">{m(r.excl)}</td>
                  <td className="num strong">{m(r.tax)}</td>
                  <td className="num">{m(r.incl)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td>Total</td><td /><td /><td />{invoices && <td />}<td className="num">{m(sum("excl"))}</td><td className="num">{m(sum("tax"))}</td><td className="num">{m(sum("incl"))}</td></tr>
            </tfoot>
          </table>
          <p className="muted">VAT is worked out line by line after each line&apos;s share of the bill discount, so a total can differ from the sum of the receipts by a few cents of rounding.</p>
        </>
      )}
    </div>
  );
}
