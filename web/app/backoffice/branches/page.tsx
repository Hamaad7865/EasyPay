import Link from "next/link";
import { Store } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { basics, RECEIPTS, today } from "@/lib/report";
import { money, withDefaults } from "@/lib/settings";
import { Wait } from "../busy";
import { Card, Empty, one, PageHead, type Search } from "../ui";
import { Delta, Figure, per, range } from "../insights/parts";

const PATH = "/backoffice/branches";
const SPANS: [number, string][] = [[1, "Today"], [7, "7 days"], [30, "30 days"]];
const SORTS: Record<string, string> = { sales: "Sales", change: "Change", stock: "Needs stock", name: "Name" };

const back = (day: string, by: number) => {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - by);
  return d.toISOString().slice(0, 10);
};

type Row = {
  id: string; name: string; net: number; sales: number; before: number; low: number; out: number; coming: number; asked: number;
  tills: number; silent: number; seen: string | null; open: number; staff: number; managers: string[];
};

// Every branch on one page (the many-branches spec, section 6): what each sold beside the days before, what it is
// low on, what is on its way to it, whether its tills are talking to EasyPay, and who runs it. Someone who works at
// some of the branches sees those. The branch picker is not here: the page is the comparison.
export default async function BranchesPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const days = SPANS.find(([n]) => n === Number(one(sp.days)))?.[0] ?? 1;
  const sort = one(sp.sort) in SORTS ? one(sp.sort) : "sales";
  const d = await readTenant(ctx, async (c) => {
    const b = await basics(c, ctx.tenantId, ctx.employeeId);
    const to = today(b.tz);
    const from = back(to, days - 1);
    // today is set beside the same weekday a week ago, a span beside the one just before it
    const was = days === 1 ? [back(to, 7), back(to, 7)] : [back(from, days), back(from, 1)];
    const sums = (f: string, t: string) =>
      c.query(
        `with r as (${RECEIPTS})
         select store_id, coalesce(sum(signed_total), 0)::float8 as net,
                (count(distinct ticket_id) filter (where type = 'sale') + count(*) filter (where type = 'sale' and ticket_id is null))::int as sales
           from r group by store_id`,
        range(ctx.tenantId, f, t),
      ).then((r) => new Map((r.rows as { store_id: string; net: number; sales: number }[]).map((x) => [x.store_id, x])));
    const none = Promise.resolve(new Map<string, { net: number; sales: number }>());
    const [now, before, rows] = await Promise.all([
      b.ok ? sums(from, to) : none,
      b.ok ? sums(was[0], was[1]) : none,
      c.query(
        `with lv as (
           -- a shop's line is low at its own reorder level; a restaurant's item, at five left (as its Stock page)
           select l.store_id, l.qty, case when $2 then l.reorder_point else 5000 end as at
             from stock_levels l join items i on i.tenant_id = l.tenant_id and i.id = l.item_id and i.deleted_at is null
             left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
             left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
            where l.tenant_id = $1 and l.deleted_at is null and v.deleted_at is null and (i.track_stock or coalesce(c.is_stock, false))
         ), st as (
           select store_id, count(*) filter (where qty > 0 and qty <= at)::int as low, count(*) filter (where qty <= 0)::int as out from lv group by store_id
         ), dv as (
           select store_id, count(*)::int as tills, max(last_seen_at) as seen,
                  count(*) filter (where last_seen_at is null or last_seen_at < now() - interval '24 hours')::int as silent
             from pos_devices where tenant_id = $1 and deleted_at is null group by store_id
         )
         select s.id, s.name, coalesce(st.low, 0) as low, coalesce(st.out, 0) as out,
                (select count(*)::int from stock_transfers t where t.tenant_id = $1 and t.to_store = s.id and t.status = 'sent' and t.deleted_at is null) as coming,
                (select count(*)::int from stock_requests r where r.tenant_id = $1 and r.from_store = s.id and r.status = 'open' and r.deleted_at is null) as asked,
                coalesce(dv.tills, 0) as tills, coalesce(dv.silent, 0) as silent, dv.seen,
                (select count(*)::int from shifts h where h.tenant_id = $1 and h.store_id = s.id and h.closed_at is null and h.deleted_at is null) as open,
                (select count(*)::int from employees e where e.tenant_id = $1 and e.deleted_at is null and e.is_active
                    and exists (select 1 from employee_stores es where es.tenant_id = $1 and es.employee_id = e.id and es.store_id = s.id and es.deleted_at is null)) as staff,
                -- who runs it: those with a login of the back office who work here and not everywhere
                array(select e.name from employees e where e.tenant_id = $1 and e.deleted_at is null and e.is_active and e.auth_user_id is not null
                         and has_perm(e.id, 'backoffice.access') and s.id = any(employee_branches(e.id)) order by e.name) as managers
           from stores s left join st on st.store_id = s.id left join dv on dv.store_id = s.id
          where s.tenant_id = $1 and s.deleted_at is null order by s.created_at, s.id`,
        [ctx.tenantId, ctx.mode === "retail"],
      ),
    ]);
    const all = (rows.rows as Omit<Row, "net" | "sales" | "before">[]).map((r): Row => ({
      ...r, net: now.get(r.id)?.net ?? 0, sales: now.get(r.id)?.sales ?? 0, before: before.get(r.id)?.net ?? 0,
    }));
    return { all, ok: b.ok, s: withDefaults(b.settings), stock: (await c.query(`select has_perm($1, 'stock.view') or (not $2 and has_perm($1, 'items.edit')) as ok`, [ctx.employeeId, ctx.mode === "retail"])).rows[0].ok as boolean };
  });
  const m = (v: number) => money(Math.round(v), d.s.decimals);
  const head = <PageHead title="Branches" lede={days === 1 ? "Every branch side by side, today so far, beside the whole of the same day last week." : `Every branch side by side, over the last ${days} days, beside the ${days} before.`} />;
  if (d.all.length === 0) {
    return (
      <div>
        {head}
        <Empty icon={Store} title="No branch to show">Someone who may change staff can say where you work, on the Staff page.</Empty>
      </div>
    );
  }
  const move = (r: Row) => (r.before > 0 ? (r.net - r.before) / r.before : r.net > 0 ? 1 : 0);
  const rows = [...d.all].sort((a, b) =>
    sort === "name" ? a.name.localeCompare(b.name)
    : sort === "stock" ? b.out - a.out || b.low - a.low || a.name.localeCompare(b.name)
    : sort === "change" ? move(a) - move(b) || a.name.localeCompare(b.name)
    : b.net - a.net || a.name.localeCompare(b.name));
  const sum = (f: (r: Row) => number) => d.all.reduce((a, r) => a + f(r), 0);
  const net = sum((r) => r.net);
  const top = Math.max(...d.all.map((r) => r.net), 0);
  const quiet = d.all.filter((r) => r.tills > 0 && r.silent === r.tills);
  const to = (p: { days?: number; sort?: string }) => `${PATH}?days=${p.days ?? days}&sort=${p.sort ?? sort}`;
  return (
    <div>
      {head}
      <div className="bo-chips insight-spans">
        {SPANS.map(([n, label]) => <Link key={n} href={to({ days: n })} className={n === days ? "on" : undefined}>{label}<Wait /></Link>)}
        <span>
          In order of{" "}
          {Object.entries(SORTS).filter(([k]) => (k === "stock" ? d.stock : d.ok || k === "name")).map(([k, label], i) => (
            <span key={k}>{i > 0 && " "}{k === sort ? <strong>{label}</strong> : <Link href={to({ sort: k })}>{label}</Link>}</span>
          ))}
        </span>
      </div>
      <div className="stats">
        {d.ok && <Figure label="Sales, all branches" value={m(net)} now={net} before={sum((r) => r.before)} />}
        {d.ok && <Figure label="Average sale" value={m(per(net, sum((r) => r.sales)))} note={`${sum((r) => r.sales).toLocaleString("en-US")} sales`} />}
        {d.stock && <Figure label="Lines out or low" value={(sum((r) => r.out) + sum((r) => r.low)).toLocaleString("en-US")} note={`${sum((r) => r.out).toLocaleString("en-US")} of them out`} />}
        <Figure label="Branches out of touch" value={String(quiet.length)} note={quiet.length ? quiet.slice(0, 3).map((r) => r.name).join(", ") + (quiet.length > 3 ? ` and ${quiet.length - 3} more` : "") : "every branch's tills were heard in 24 hours"} />
      </div>
      <Card flush>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Branch</th>
                {d.ok && <><th className="num">Sales</th><th>Change</th><th className="num">Receipts</th><th className="num">Average</th></>}
                {d.stock && <><th className="num">Out</th><th className="num">Low</th><th>On the way</th></>}
                <th>Tills</th><th>Run by</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="strong">
                    {r.name}
                    {d.ok && top > 0 && <span className="branch-bar" aria-hidden="true"><i style={{ width: `${Math.max(0, Math.round((r.net / top) * 100))}%` }} /></span>}
                  </td>
                  {d.ok && (
                    <>
                      <td className="num strong">{m(r.net)}</td>
                      <td><Delta now={r.net} before={r.before} fresh="New" /></td>
                      <td className="num">{r.sales.toLocaleString("en-US")}</td>
                      <td className="num">{r.sales > 0 ? m(per(r.net, r.sales)) : <span className="muted">None</span>}</td>
                    </>
                  )}
                  {d.stock && (
                    <>
                      <td className="num" style={r.out ? { color: "var(--red)" } : undefined}>{r.out}</td>
                      <td className="num" style={r.low ? { color: "var(--amber)" } : undefined}>{r.low}</td>
                      <td>
                        {r.coming > 0 && <span className="badge amber">{r.coming} to receive</span>}{" "}
                        {r.asked > 0 && <span className="badge blue">{r.asked} to answer</span>}
                        {r.coming + r.asked === 0 && <span className="muted">Nothing</span>}
                      </td>
                    </>
                  )}
                  <td>
                    {r.tills === 0 ? <span className="muted">None set up</span>
                      : r.silent === r.tills ? <span className="badge red">Not heard for a day</span>
                      : r.silent > 0 ? <span className="badge amber">{r.silent} of {r.tills} silent</span>
                      : <span className="badge green">{r.tills} online today</span>}
                    {r.open > 0 && <span className="sub">{r.open} {r.open === 1 ? "day" : "days"} open</span>}
                  </td>
                  <td>{r.managers.length ? r.managers.join(", ") : <span className="muted">No login of its own</span>}<span className="sub">{r.staff} {r.staff === 1 ? "person" : "people"}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      {!d.ok && <p className="muted">Sales are shown to someone who may see reports.</p>}
    </div>
  );
}
