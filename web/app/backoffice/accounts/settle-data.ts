import type { PoolClient } from "pg";
import type { TenantContext } from "@/lib/tenant";
import { fmtDay } from "@/lib/report";
import { openDocs, type Debtor } from "@/lib/owed";
import { REAL_KINDS } from "@/lib/settle";
import type { SettleDoc } from "./settle";

// What the Settle panel offers this login: the customer's open bills if its role takes payments, their invoices if it
// manages invoices, of the branches it works at; and the shop's payment types that are money.
export async function settleData(c: PoolClient, ctx: TenantContext, them: Debtor | null): Promise<{ docs: SettleDoc[]; types: { id: string; name: string }[] }> {
  if (!them || openDocs(them).length === 0) return { docs: [], types: [] };
  const may = (await c.query(`select has_perm($1, 'payment.take') as bill, has_perm($1, 'invoices.manage') as invoice`, [ctx.employeeId])).rows[0] as { bill: boolean; invoice: boolean };
  const docs = openDocs(them)
    .filter((d) => may[d.kind] && (ctx.scope === null || ctx.scope.includes(d.store_id)))
    .map((d) => ({ kind: d.kind, id: d.id, number: d.number, owed: d.owed, overdue: d.overdue, says: `${d.kind === "invoice" ? "Invoice" : "Bill"} of ${fmtDay(d.day)} · ${d.age} ${d.age === 1 ? "day" : "days"}${d.overdue ? ", overdue" : ""}` }));
  if (docs.length === 0) return { docs, types: [] };
  const types = (
    await c.query(`select id, name from payment_types where tenant_id = $1 and deleted_at is null and is_active and kind = any($2) order by sort_order, name`, [ctx.tenantId, REAL_KINDS])
  ).rows as { id: string; name: string }[];
  return { docs: types.length ? docs : [], types };
}
