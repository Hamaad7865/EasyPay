import Link from "next/link";
import { notFound, redirect, unstable_rethrow } from "next/navigation";
import { Boxes } from "lucide-react";
import { isLimited, onlyFor, requirePerm } from "@/lib/tenant";
import { readTenant, withTenant } from "@/lib/db";
import { text, UUID } from "@/lib/action";
import { everyBranchOf } from "@/lib/branch";
import { BULK_STATUS, bulkProblem, type BulkStatus } from "@/lib/bulk";
import { loadSettings, money } from "@/lib/settings";
import { units } from "@/lib/stock";
import { Submit } from "../../busy";
import { Card, Empty, Flash, PageHead, type Search } from "../../ui";
import { DAY, mayOf, PATH } from "./shared";
import { Where } from "./where";

// A new one starts as an empty draft, and opens on its own page, where its products are added.
async function start(f: FormData) {
  "use server";
  let to = PATH;
  try {
    const ctx = await requirePerm("stock.receive");
    const supplier = String(f.get("supplier") ?? "");
    if (!UUID.test(supplier)) throw new Error("pick-supplier");
    const deliver = f.get("deliver") === "one" ? "one" : "each";
    const at = String(f.get("deliver_to") ?? "");
    if (deliver === "one" && !UUID.test(at)) throw new Error("pick-branch");
    const day = String(f.get("expected") ?? "");
    const made = await withTenant(ctx, async (c) =>
      (
        await c.query(`select bulk_save($1, $2, null, $3, $4, $5, $6, $7, '[]'::jsonb) as r`, [
          ctx.tenantId, ctx.employeeId, supplier, deliver, deliver === "one" ? at : null, DAY.test(day) ? day : null, text(f, "note", 200) || null,
        ])
      ).rows[0].r as { id: string },
    );
    to = `${PATH}/${made.id}`;
  } catch (e) {
    unstable_rethrow(e);
    const said = e instanceof Error ? e.message : "";
    const why = said === "pick-supplier"
      ? "Pick the supplier the order is for."
      : said === "pick-branch"
        ? "Pick the branch it is all delivered to."
        : said.startsWith("Forbidden")
          ? "Your role cannot order from suppliers."
          : said.includes("suspended")
            ? said
            : (bulkProblem(said) ?? "The order could not be made. Nothing was saved.");
    redirect(`${PATH}?err=${encodeURIComponent(why)}`);
  }
  redirect(to);
}

type Row = {
  id: string; number: string; status: BulkStatus; supplier: string | null; to_name: string | null; expected: string | null;
  branches: number; units: string; total: string; got: string; orders: number; done: number;
};

// One order for what every branch needs of a supplier. A login that works at some branches sees the ones that are
// delivered to one of them, and shares those out.
export default async function BulkOrdersPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await onlyFor("retail");
  const d = await readTenant(ctx, async (c) => {
    const [may, every, rows, suppliers, settings] = [
      await mayOf(c, ctx.employeeId),
      await everyBranchOf(c),
      (
        await c.query(
          `select b.id, b.number, b.status, s.name as supplier, st.name as to_name, b.expected_on::text as expected,
                  coalesce(l.branches, 0)::int as branches, coalesce(l.units, 0) as units, coalesce(l.total, 0) as total,
                  coalesce(g.got, 0) as got, coalesce(o.orders, 0)::int as orders, coalesce(o.done, 0)::int as done
             from bulk_orders b
             left join suppliers s on s.tenant_id = b.tenant_id and s.id = b.supplier_id
             left join stores st on st.tenant_id = b.tenant_id and st.id = b.deliver_to
             left join lateral (select count(distinct p.store_id) as branches, sum(p.qty) as units, sum(round(p.qty::numeric * x.unit_cost / 1000)) as total
                                  from bulk_order_lines x join bulk_order_splits p on p.tenant_id = x.tenant_id and p.line_id = x.id
                                 where x.tenant_id = b.tenant_id and x.bulk_id = b.id) l on true
             left join lateral (select count(*) as orders, count(*) filter (where po.status in ('received', 'closed', 'cancelled')) as done
                                  from purchase_orders po where po.tenant_id = b.tenant_id and po.bulk_id = b.id and po.deleted_at is null) o on true
             left join lateral (select sum(dl.qty) as got from purchase_orders po
                                  join deliveries dv on dv.tenant_id = po.tenant_id and dv.order_id = po.id
                                  join delivery_lines dl on dl.tenant_id = dv.tenant_id and dl.delivery_id = dv.id
                                 where po.tenant_id = b.tenant_id and po.bulk_id = b.id and dl.order_line_id is not null) g on true
            where b.tenant_id = $1 and b.deleted_at is null and ($2 or b.status = 'sent')
            order by b.status = 'draft' desc, b.created_at desc limit 200`,
          [ctx.tenantId, !isLimited(ctx)],
        )
      ).rows as Row[],
      (await c.query(`select id, name from suppliers where tenant_id = $1 and deleted_at is null order by lower(name)`, [ctx.tenantId])).rows as { id: string; name: string }[],
      await loadSettings(c, ctx.tenantId),
    ];
    return { may, every, rows, suppliers, decimals: settings.decimals };
  });
  if (d.every.length < 2 || !d.may.view) notFound();
  const showCost = d.may.receive || d.may.costs;
  const makes = d.may.receive && !isLimited(ctx);
  return (
    <div>
      <PageHead title="Orders for all branches" lede="One order to a supplier for what every branch needs. It is delivered to each branch, or to one that sends the others their part.">
        <Link href="/backoffice/purchase-orders" className="btn btn-quiet">Purchase orders</Link>
      </PageHead>
      <Flash sp={sp} />
      {makes &&
        (d.suppliers.length === 0 ? (
          <p className="note warn">
            An order is placed with a supplier. Add the first one under <Link href="/backoffice/suppliers">Suppliers</Link>.
          </p>
        ) : (
          <Card title="New order for all branches">
            <form action={start}>
              <div className="grid-3" style={{ gap: "0 20px" }}>
                <label className="field">
                  Supplier
                  <select name="supplier" required defaultValue="">
                    <option value="" disabled>Pick a supplier</option>
                    {d.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </label>
                <Where branches={d.every} deliver="each" to="" />
                <label className="field">
                  Expected on
                  <input type="date" name="expected" />
                </label>
                <label className="field">
                  Note for the supplier
                  <input name="note" maxLength={200} />
                </label>
              </div>
              <Submit>Start the order</Submit>
            </form>
          </Card>
        ))}
      {d.rows.length === 0 ? (
        <Empty icon={Boxes} title="None yet">
          {makes ? "Start one above. It can add what every branch is low on by itself." : "An order that head office has delivered to your branch for the others shows here."}
        </Empty>
      ) : (
        <Card flush>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Order</th><th>Supplier</th><th>Status</th><th>Delivered to</th><th>Expected</th><th className="num">Ordered</th><th className="num">Arrived</th>
                  {showCost && <th className="num">Total</th>}
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="strong"><Link href={`${PATH}/${r.id}`}>{r.number}</Link></td>
                    <td>{r.supplier ?? <span className="muted">Removed</span>}</td>
                    <td>
                      {r.status === "sent" && r.done > 0 && r.done === r.orders ? <span className="badge green">Done</span> : <span className={BULK_STATUS[r.status][1]}>{BULK_STATUS[r.status][0]}</span>}
                      {r.status === "sent" && r.orders > 1 && r.done < r.orders && <span className="sub muted">{r.done} of {r.orders} branches done</span>}
                    </td>
                    <td>{r.to_name ?? (r.branches === 0 ? <span className="muted">Each branch</span> : r.branches === 1 ? "1 branch" : `${r.branches} branches`)}{r.to_name && r.branches > 0 && <span className="sub muted">for {r.branches === 1 ? "1 branch" : `${r.branches} branches`}</span>}</td>
                    <td>{r.expected ?? <span className="muted">Not set</span>}</td>
                    <td className="num">{units(Number(r.units))}</td>
                    <td className="num">{Number(r.got) > 0 ? units(Number(r.got)) : <span className="muted">None</span>}</td>
                    {showCost && <td className="num">{money(Number(r.total), d.decimals)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
