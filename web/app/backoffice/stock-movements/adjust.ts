"use server";

import { act, backTo, Refused, text, UUID, uuid } from "@/lib/action";
import { formBranch } from "@/lib/branch";
import { adjustPlan, adjustProblem, units } from "@/lib/stock";

const PATH = "/backoffice/stock-movements";

// A quantity as typed, in thousandths: "3", "1.5" or "1,5", above zero.
function amount(f: FormData, k: string): number {
  const m = /^(\d{1,7})(?:[.,](\d{1,3}))?$/.exec(String(f.get(k) ?? "").trim());
  const n = m ? Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0")) : 0;
  if (n <= 0) throw new Refused("Type how many, as a number above zero.");
  return n;
}

// Stock put in or taken out by hand, from the Movements page's form (2026-12-06). The rules are held here, in
// TypeScript (lib/stock.ts adjustPlan): the direction, a reason that goes that way, a note that says why, and the
// floor: nothing is taken out that the line does not hold. The write goes through the stock engine's own
// stock_move, which keeps the branch's level and the product's total in step. A line is locked before it is read
// and the engine locks it again: the engine locks a line first and the product's row second, and so does this,
// so a sale and this change cannot each wait on the other. Stock put in this way has no cost, so the average
// does not move: a delivery with a cost is received under Purchase orders.
export async function adjustStock(f: FormData) {
  await act("stock.adjust", backTo(f, PATH), async (c, ctx) => {
    const item = uuid(f, "item");
    const variant = UUID.test(String(f.get("variant") ?? "")) ? String(f.get("variant")) : null;
    const qty = amount(f, "qty");
    const plan = adjustPlan(String(f.get("dir") ?? ""), String(f.get("reason") ?? ""), text(f, "note", 400));
    if (!plan.ok) throw new Refused(plan.problem);
    // the branch whose shelf this is (multi-branch): the one named, or the account's only one
    const store = await formBranch(c, ctx.tenantId, f.get("store"));
    if (!store) throw new Refused("Pick the branch first: stock is adjusted branch by branch.");
    const found = await c.query(
      `select i.name, v.name as variant
         from items i left join item_variants v on v.tenant_id = i.tenant_id and v.item_id = i.id and v.id = $3::uuid
        where i.tenant_id = $1 and i.id = $2 and i.deleted_at is null`,
      [ctx.tenantId, item, variant],
    );
    if (found.rowCount !== 1) throw new Refused("That product is no longer there. Reload the page.");
    const line = found.rows[0] as { name: string; variant: string | null };
    const lvl = `from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3 and variant_id is not distinct from $4::uuid`;
    const was = async (lock: boolean) =>
      Number((await c.query(`select qty ${lvl}${lock ? " for update" : ""}`, [ctx.tenantId, store, item, variant])).rows[0]?.qty ?? 0);
    try {
      // a counted product, a variant chosen where it has them: the engine's own check of what a line of stock is
      await c.query(`select stock_line_ok($1, $2, $3)`, [ctx.tenantId, item, variant]);
      const have = await was(true);
      if (plan.dir === "out" && have < qty) throw new Refused(adjustProblem("not-enough-stock", units(have)) ?? "There is not that much on hand.");
      await c.query(`select stock_move($1, $2, $3, $4, $5, $6, null, null, null, $7, $8)`, [
        ctx.tenantId, store, item, variant, plan.dir === "out" ? -qty : qty, plan.reason, ctx.employeeId, plan.note,
      ]);
    } catch (e) {
      if (e instanceof Refused) throw e;
      const said = adjustProblem(e instanceof Error ? e.message : "", "0");
      if (said) throw new Refused(said);
      throw e;
    }
    return `${line.name}${line.variant ? ", " + line.variant : ""}: ${units(await was(false))} on hand.`;
  });
}
