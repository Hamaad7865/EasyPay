import Link from "next/link";
import { PackageOpen } from "lucide-react";
import { isLimited, onlyFor } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { act, Refused, UUID } from "@/lib/action";
import { branches, everyBranchOf, pickedOf } from "@/lib/branch";
import { restockPlan } from "@/lib/restock";
import { units } from "@/lib/stock";
import { BranchPicker } from "../branch-picker";
import { Submit } from "../busy";
import { Card, Empty, Flash, PageHead, type Search } from "../ui";

const PATH = "/backoffice/restock";
const SHOWN = 8;

// The reorder levels of one branch, given to others (stock_reorder_copy, 0162): twenty branches are not typed one by one.
async function copyLevels(f: FormData) {
  "use server";
  await act("items.edit", PATH, async (c, ctx) => {
    const from = String(f.get("from") ?? "");
    const to = f.getAll("to").map(String).filter((s) => UUID.test(s) && s !== from);
    if (!UUID.test(from)) throw new Refused("Pick the branch to copy from.");
    if (to.length === 0) throw new Refused("Tick at least one other branch.");
    const n = (await c.query(`select stock_reorder_copy($1, $2, $3, $4::uuid[]) as n`, [ctx.tenantId, ctx.employeeId, from, to])).rows[0].n as number;
    return n === 0 ? "Those branches had the same reorder levels already." : `${n} reorder ${n === 1 ? "level" : "levels"} set.`;
  });
}

// What the branches are low on, set against what other branches have to spare (the many-branches spec, section 5):
// one card for each pair, which opens a transfer already filled in; and what nobody can spare, to order.
export default async function RestockPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await onlyFor("retail");
  const d = await readTenant(ctx, async (c) => {
    const mine = await branches(c, ctx.tenantId);
    const every = await everyBranchOf(c);
    const picked = await pickedOf(mine);
    const may = (await c.query(`select has_perm($1, 'stock.view') as view, has_perm($1, 'stock.adjust') as adjust, has_perm($1, 'stock.receive') as receive, has_perm($1, 'items.edit') as edit`, [ctx.employeeId])).rows[0] as { view: boolean; adjust: boolean; receive: boolean; edit: boolean };
    const p = may.view ? await restockPlan(c) : { moves: [], short: [] };
    const ids = [...new Set([...p.moves, ...p.short].map((x) => x.key.split(":")[0]))];
    const names = new Map(
      ((await c.query(
        `select i.id::text || coalesce(':' || v.id::text, '') as key, i.name || coalesce(', ' || v.name, '') as label
           from items i left join item_variants v on v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null
          where i.tenant_id = $1 and i.id = any($2::uuid[])`,
        [ctx.tenantId, ids],
      )).rows as { key: string; label: string }[]).map((r) => [r.key, r.label]),
    );
    // how many products each branch has a reorder level for: with none, nothing here can be worked out
    const levels = new Map(
      ((await c.query(`select store_id, count(*)::int as n from stock_levels where tenant_id = $1 and reorder_point is not null and deleted_at is null group by store_id`, [ctx.tenantId])).rows as { store_id: string; n: number }[]).map((r) => [r.store_id, r.n]),
    );
    return { mine, every, picked, may, p, names, levels };
  });
  const head = (
    <PageHead title="Restock branches" lede="What a branch is low on, and which other branch has it to spare. Order from a supplier only what no branch can send.">
      <BranchPicker all={d.mine} picked={d.picked?.id ?? null} />
      <Link href="/backoffice/transfers" className="btn btn-quiet">Transfers</Link>
    </PageHead>
  );
  if (d.every.length < 2 || !d.may.view) {
    return (
      <div>
        {head}
        <Empty icon={PackageOpen} title={d.may.view ? "This account has one branch" : "Your role cannot see stock"}>
          {d.may.view ? "Stock is sent between branches. EasyPay adds a branch when you open one." : "Ask the owner to tick See stock on your role, under Roles and permissions."}
        </Empty>
      </div>
    );
  }
  const name = (id: string) => d.every.find((b) => b.id === id)?.name ?? "";
  const mine = (id: string) => (d.picked ? d.picked.id === id : d.mine.some((b) => b.id === id));
  const works = (id: string) => d.mine.some((b) => b.id === id);
  const pairs = new Map<string, { from: string; to: string; lines: { key: string; qty: number }[] }>();
  for (const m of d.p.moves) {
    if (!mine(m.from) && !mine(m.to)) continue;
    const k = `${m.from}:${m.to}`;
    const g = pairs.get(k) ?? { from: m.from, to: m.to, lines: [] };
    g.lines.push({ key: m.key, qty: m.qty });
    pairs.set(k, g);
  }
  const cards = [...pairs.values()].sort((a, b) => name(a.from).localeCompare(name(b.from)) || name(a.to).localeCompare(name(b.to)));
  const short = d.p.short.filter((s) => mine(s.store)).map((s) => ({ ...s, branch: name(s.store), label: d.names.get(s.key) ?? "" })).sort((a, b) => a.branch.localeCompare(b.branch) || a.label.localeCompare(b.label));
  const unset = d.mine.filter((b) => mine(b.id) && !d.levels.get(b.id));
  return (
    <div>
      {head}
      <Flash sp={sp} />
      {unset.length > 0 && (
        <p className="note warn">
          {unset.length === 1 ? `${unset[0].name} has` : `${unset.length} branches have`} no reorder levels yet, so nothing says when {unset.length === 1 ? "it is" : "they are"} low.{" "}
          {d.may.edit && d.mine.length > 1 ? "Copy them from another branch below, or set them on a product's page." : "They are set on a product's page."}
        </p>
      )}
      {cards.length === 0 && short.length === 0 ? (
        <Empty icon={PackageOpen} title="No branch is low">A branch is low when it holds its reorder level or less, with nothing on the way.</Empty>
      ) : (
        <div className="grid-2">
          {cards.map((g) => (
            <Card
              key={g.from + g.to}
              title={`${name(g.from)} to ${name(g.to)}`}
              lede={`${g.lines.length} ${g.lines.length === 1 ? "line" : "lines"}, ${units(g.lines.reduce((a, l) => a + l.qty, 0))} ${g.lines.reduce((a, l) => a + l.qty, 0) === 1000 ? "unit" : "units"}`}
              action={
                works(g.from) && d.may.adjust ? <Link href={`/backoffice/transfers/new?fill=${g.from}:${g.to}`} className="btn btn-sm">Make the transfer</Link>
                : works(g.to) && (d.may.adjust || d.may.receive) ? <Link href={`/backoffice/transfers/requests/new?fill=${g.from}:${g.to}`} className="btn btn-sm">Ask {name(g.from)}</Link>
                : undefined
              }
              flush
            >
              <table>
                <tbody>
                  {g.lines.slice(0, SHOWN).map((l) => <tr key={l.key}><td className="strong">{d.names.get(l.key) ?? ""}</td><td className="num">{units(l.qty)}</td></tr>)}
                  {g.lines.length > SHOWN && <tr><td colSpan={2} className="muted">and {g.lines.length - SHOWN} more</td></tr>}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
      )}
      {short.length > 0 && (
        <Card
          title="To order from a supplier"
          lede="No branch has enough of these to spare."
          action={!d.may.receive ? undefined : isLimited(ctx) ? <Link href="/backoffice/purchase-orders" className="btn-quiet btn-sm">Purchase orders</Link> : <Link href="/backoffice/purchase-orders/bulk" className="btn-quiet btn-sm">One order for all branches</Link>}
          flush
        >
          <div className="table-scroll">
            <table>
              <thead><tr><th>Branch</th><th>Product</th><th className="num">Has, with what is coming</th><th className="num">Still needs</th></tr></thead>
              <tbody>
                {short.slice(0, 200).map((s) => <tr key={s.store + s.key}><td>{s.branch}</td><td className="strong">{s.label}</td><td className="num">{units(s.have)}</td><td className="num strong">{units(s.qty)}</td></tr>)}
              </tbody>
            </table>
          </div>
          {short.length > 200 && <p className="muted" style={{ padding: "0 20px" }}>The first 200 of {short.length}. Pick a branch at the top for its own.</p>}
        </Card>
      )}
      {d.may.edit && d.mine.length > 1 && (
        <Card title="Copy reorder levels" lede="Every reorder level of one branch, given to the ones you tick. Levels they have for other products stay.">
          <form action={copyLevels}>
            <label className="field">
              From
              <select name="from" defaultValue={[...d.mine].sort((a, b) => (d.levels.get(b.id) ?? 0) - (d.levels.get(a.id) ?? 0))[0].id}>
                {d.mine.map((b) => <option key={b.id} value={b.id}>{b.name} ({d.levels.get(b.id) ?? 0} set)</option>)}
              </select>
            </label>
            <div className="grid-3">
              {d.mine.map((b) => (
                <label key={b.id} className="check"><input type="checkbox" name="to" value={b.id} defaultChecked={!d.levels.get(b.id)} /><span>{b.name}</span></label>
              ))}
            </div>
            <Submit>Copy levels</Submit>
          </form>
        </Card>
      )}
    </div>
  );
}
