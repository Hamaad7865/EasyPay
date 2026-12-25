import { ClipboardList } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { money } from "@/lib/settings";
import { args, clock, filters, RECEIPTS, reportStart } from "@/lib/report";
import { pickedOf } from "@/lib/branch";
import { tillsAt } from "@/lib/tills";
import { Empty, Flash, PageHead, type Search } from "../../ui";
import { ReportFilters, Stat } from "../parts";
import { BranchPicker } from "../../branch-picker";
import { TillPicker } from "../../till-picker";
import { ReceiptCard, type ReceiptHead, receiptParts } from "../../receipt-card";
import { openSales } from "@/lib/open-sales";
import { OpenSales } from "./open";

const LIMIT = 300;

export default async function OrderDetails({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const d = await readTenant(ctx, async (c) => {
    const { l, ok, s } = await reportStart(c, ctx.tenantId, ctx.employeeId);
    const f = filters(sp, l.tz, (await pickedOf(l.stores))?.id ?? null, l.tills);
    if (!ok) return { l, f, ok: false as const };
    const heads = (
      await c.query(
        `with r as (${RECEIPTS})
         select r.id, r.number, r.type, r.at, r.subtotal, r.discount_total, r.tax_total, r.rounding, r.total, r.needs_review, r.store_name,
                (select pd.name from pos_devices pd where pd.tenant_id = $1 and pd.id = r.device_id) as till,
                r.order_name, r.covers, r.note, e.name as cashier, w.name as waiter, o.name as dining, tb.name as table_name,
                (select x.number from receipts x where x.tenant_id = $1 and x.id = r.refund_of) as refund_number
           from r
           left join employees e on e.tenant_id = $1 and e.id = r.employee_id
           left join employees w on w.tenant_id = $1 and w.id = r.opened_by
           left join dining_options o on o.tenant_id = $1 and o.id = r.dining_option_id
           left join tables tb on tb.tenant_id = $1 and tb.id = r.table_id
          where ($9::uuid is null or exists (select 1 from receipt_payments_effective p
                   where p.tenant_id = $1 and p.receipt_id = r.id and p.payment_type_id = $9::uuid))
          order by r.at desc limit ${LIMIT + 1}`,
        [...args(ctx.tenantId, f), f.payment],
      )
    ).rows as ReceiptHead[];
    // every branch whatever is picked: the bell counts them all and leads here
    const open = await openSales(c, ctx.tenantId);
    const may = (await c.query(`select has_perm($1, 'settings.device') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
    return { l, f, ok: true as const, s, open, may, heads, parts: await receiptParts(c, ctx.tenantId, heads.slice(0, LIMIT).map((h) => h.id)) };
  });
  const shop = ctx.mode === "retail";
  const head = (
    <PageHead
      title={shop ? "Sales" : "Orders"}
      lede={
        shop
          ? "Every receipt in full: what was sold, by whom, the discounts, the tax and how it was paid. Open a line to see it all."
          : "Every receipt in full: what was ordered, by whom, the discounts, the tax and how it was paid. Open a line to see it all."
      }
    >
      <BranchPicker all={d.l.stores} picked={d.f.store} />
      <TillPicker all={d.l.tills} branches={d.l.stores} store={d.f.store} picked={d.f.till} />
    </PageHead>
  );
  if (!d.ok) return <div>{head}<div className="note warn">Your role does not include seeing reports.</div></div>;
  const m = (v: string | number) => money(Number(v), d.s.decimals);
  const at = clock(d.l.tz);
  const shown = d.heads.slice(0, LIMIT);
  const branches = d.f.store === null && d.l.stores.length > 1;
  const tills = d.f.till === null && tillsAt(d.l.tills, d.f.store).length > 1;
  const where = (h: ReceiptHead) => [branches && h.store_name, tills && h.till].filter((x): x is string => !!x);
  const total = shown.reduce((a, h) => a + (h.type === "refund" ? -1 : 1) * Number(h.total), 0);
  return (
    <div>
      {head}
      <Flash sp={sp} />
      <OpenSales rows={d.open} mode={ctx.mode} m={m} at={at} many={d.l.stores.length > 1} may={d.may} />
      <ReportFilters path="/backoffice/reports/orders" f={d.f} l={d.l} show={["employee", "payment", "kind"]} />
      {shown.length === 0 ? (
        <Empty icon={ClipboardList} title="No receipts in these days">Pick other dates, or clear the filters.</Empty>
      ) : (
        <>
          <div className="stats">
            <Stat label="Receipts shown" value={String(shown.length)} note={d.heads.length > LIMIT ? `the latest ${LIMIT}; narrow the dates to see the rest` : undefined} />
            <Stat label="Sales" value={String(shown.filter((h) => h.type === "sale").length)} />
            <Stat label="Refunds" value={String(shown.filter((h) => h.type === "refund").length)} />
            <Stat label="Total" value={m(total)} />
          </div>
          {/* All branches of an account with several, and All tills where there are several: each receipt says where it was made */}
          {shown.map((h) => <ReceiptCard key={h.id} h={h} parts={d.parts} m={m} at={at} mode={ctx.mode} more={where(h)} />)}
        </>
      )}
    </div>
  );
}
