import type { PoolClient } from "pg";
import { plan, type RestockLine } from "@/lib/restock-plan";
import { branchesOf, may, Refusal, type Who } from "@/lib/stock-between";

// Restock branches, from the database: restock_lines() (migration 0162) and the plan made of it.

export async function restockPlan(c: PoolClient) {
  const rows = (
    await c.query(
      `select store_id as store, item_id::text || coalesce(':' || variant_id::text, '') as key, qty, reorder_point as "reorderPoint",
              reorder_qty as "reorderQty", coming, sold30 from restock_lines()`,
    )
  ).rows as RestockLine[];
  return plan(rows);
}

// What the plan sends from one branch to another, as the lines a transfer or a request starts with.
export async function fillFor(c: PoolClient, from: string, to: string): Promise<{ key: string; qty: number }[]> {
  return (await restockPlan(c)).moves.filter((m) => m.from === from && m.to === to).map((m) => ({ key: m.key, qty: m.qty }));
}

// The reorder levels one branch has, given to others, over what they had. Says how many changed.
export async function copyReorder(c: PoolClient, who: Who, from: string, to: string[]): Promise<number> {
  if (!(await may(c, who, "items.edit"))) throw new Refusal("forbidden");
  const others = [...new Set(to.map((s) => s.toLowerCase()))].filter((s) => s !== from.toLowerCase());
  if (others.length === 0) throw new Refusal("no-branch");
  const there = (await c.query(`select count(*)::int as n from stores where tenant_id = $1 and deleted_at is null and id = any($2::uuid[])`, [who.tenant, [from, ...others]])).rows[0].n;
  if (there !== others.length + 1) throw new Refusal("unknown-store");
  const at = await branchesOf(c, who.employee);
  if (at && others.some((s) => !at.includes(s))) throw new Refusal("other-branch");
  // a branch that never held the product gets an empty level: the product has one where it is copied from, so nothing of
  // the item's total is owed to it (stock_level_for, 0067)
  await c.query(
    `insert into stock_levels (tenant_id, store_id, item_id, variant_id, qty, avg_cost)
       select l.tenant_id, s, l.item_id, l.variant_id, 0, l.avg_cost from stock_levels l cross join unnest($3::uuid[]) s
        where l.tenant_id = $1 and l.store_id = $2 and l.deleted_at is null and l.reorder_point is not null
        order by l.item_id, l.variant_id, s
     on conflict do nothing`,
    [who.tenant, from, others],
  );
  const r = await c.query(
    `update stock_levels t set reorder_point = l.reorder_point, reorder_qty = l.reorder_qty from stock_levels l
      where l.tenant_id = $1 and l.store_id = $2 and l.deleted_at is null and l.reorder_point is not null
        and t.tenant_id = $1 and t.store_id = any($3::uuid[]) and t.item_id = l.item_id and t.variant_id is not distinct from l.variant_id
        and (t.reorder_point is distinct from l.reorder_point or t.reorder_qty is distinct from l.reorder_qty)`,
    [who.tenant, from, others],
  );
  return r.rowCount ?? 0;
}
