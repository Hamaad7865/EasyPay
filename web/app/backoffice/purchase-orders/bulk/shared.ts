import type { PoolClient } from "pg";
import { Refused, UUID } from "@/lib/action";
import { bulkProblem } from "@/lib/bulk";

// What the pages of one order for all branches share on the server.
export const PATH = "/backoffice/purchase-orders/bulk";
export const DAY = /^\d{4}-\d{2}-\d{2}$/;

// Runs what changes one; a refusal of the database's (migration 0163) comes back as the sentence for it.
export async function told<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const why = e instanceof Error ? bulkProblem(e.message) : null;
    if (why) throw new Refused(why);
    throw e;
  }
}

const qtyOk = (q: unknown): q is number => Number.isInteger(q) && (q as number) >= 0 && (q as number) <= 2_000_000_000;

// A form's one field, `lines`, read; `lines_ok` is empty while something typed was not a number.
function rowsOf(f: FormData): Record<string, unknown>[] {
  if (String(f.get("lines_ok") ?? "") !== "1") throw new Refused("A quantity or a cost on one of the lines is not a number. Nothing was saved.");
  let raw: unknown = null;
  try {
    raw = JSON.parse(String(f.get("lines") ?? "[]"));
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw) || raw.length > 10_000) throw new Refused("The lines could not be read. Reload the page and try again.");
  return raw.map((x) => (x ?? {}) as Record<string, unknown>);
}
const unread = () => new Refused("The lines could not be read. Reload the page and try again.");
const variantOf = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));

// The order as it is being written: each product with its cost and how many each branch gets.
export function orderLinesOf(f: FormData) {
  const rows = rowsOf(f);
  if (rows.length > 500) throw new Refused("That is more than 500 products. Make it in two orders.");
  return rows.map((o) => {
    const item = String(o.item_id ?? "");
    const variant = variantOf(o.variant_id);
    const at = (o.at ?? {}) as Record<string, unknown>;
    if (!UUID.test(item) || (variant !== null && !UUID.test(variant)) || !qtyOk(o.unit_cost)) throw unread();
    if (typeof at !== "object" || Object.entries(at).some(([s, q]) => !UUID.test(s) || !qtyOk(q))) throw unread();
    return { item_id: item, variant_id: variant, unit_cost: o.unit_cost, at: at as Record<string, number> };
  });
}

// What is sent on to each branch.
export function splitLinesOf(f: FormData) {
  return rowsOf(f).map((o) => {
    const variant = variantOf(o.variant);
    if (!UUID.test(String(o.store)) || !UUID.test(String(o.item)) || (variant !== null && !UUID.test(variant)) || !qtyOk(o.qty)) throw unread();
    return { store: String(o.store), item: String(o.item), variant, qty: o.qty };
  });
}

export type May = { view: boolean; receive: boolean; adjust: boolean; costs: boolean };
export const mayOf = async (c: PoolClient, employeeId: string) =>
  (
    await c.query(`select has_perm($1, 'stock.view') as view, has_perm($1, 'stock.receive') as receive, has_perm($1, 'stock.adjust') as adjust, has_perm($1, 'costs.view') as costs`, [employeeId])
  ).rows[0] as May;
