import type { PoolClient } from "pg";
import { plan, type RestockLine } from "@/lib/restock-plan";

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
