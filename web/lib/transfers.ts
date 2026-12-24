import type { PoolClient } from "pg";
import { redirect, unstable_rethrow } from "next/navigation";
import { isSuspended, tenantContext, type TenantContext } from "@/lib/tenant";
import { branchRefusal, withTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { units } from "@/lib/stock";

// What the pages about stock between branches share (docs/superpowers/specs/2026-12-23-many-branches-design.md,
// sections 3 and 4): the words for where a transfer or a request stands, the lines a form carries, and what was
// refused (lib/stock-between.ts, and 0138 for a transfer in one step), as a sentence.

export const TRANSFER_STATUS: Record<string, [string, string]> = {
  sent: ["On its way", "badge amber"],
  received: ["Received", "badge green"],
  cancelled: ["Called back", "badge"],
};
export const REQUEST_STATUS: Record<string, [string, string]> = {
  open: ["Waiting for an answer", "badge amber"],
  sent: ["Sent", "badge green"],
  declined: ["Declined", "badge red"],
  cancelled: ["Taken back", "badge"],
};

export type StockLineIn = { item: string; variant: string | null; qty: number };

// The lines of TransferForm (the form's `lines`), checked.
export function linesOf(f: FormData, none: string): StockLineIn[] {
  if (String(f.get("lines_ok") ?? "") !== "1") throw new Error("A quantity is not a number above zero.");
  let raw: unknown = null;
  try {
    raw = JSON.parse(String(f.get("lines") ?? "[]"));
  } catch {
    raw = null;
  }
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(none);
  if (raw.length > 500) throw new Error("That is more than 500 lines. Make it in two.");
  return raw.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const item = String(o.item ?? "");
    const variant = o.variant === null || o.variant === undefined || o.variant === "" ? null : String(o.variant);
    if (!UUID.test(item) || (variant !== null && !UUID.test(variant)) || !Number.isInteger(o.qty) || (o.qty as number) <= 0) throw new Error("The lines could not be read. Reload the page and try again.");
    return { item, variant, qty: o.qty as number };
  });
}

// `names` are the products sent, by id; `from` the sending branch's name.
export function transferProblem(e: unknown, names: Map<string, string>, from: string): string {
  const said = e instanceof Error ? e.message : "";
  const short = /^not-enough-stock:([0-9a-f-]{36}):(-?\d+)$/.exec(said);
  if (short) return `Only ${units(Number(short[2]))} of ${names.get(short[1]) ?? "a product"} ${Number(short[2]) === 1000 ? "is" : "are"} at ${from}. Nothing was sent.`;
  return (
    branchRefusal(e) ??
    {
      "same-branch": "Pick two different branches.",
      "unknown-store": "One of those branches is not one of yours. Reload the page.",
      "no-lines": "Add what is sent first.",
      "bad-quantity": "A quantity is not a number the paper allows: nothing below zero, and no more than was sent.",
      "not-counted": "One of the products does not count stock, so it cannot be sent.",
      "pick-variant": "One of the products has sizes or colours: pick which one is sent.",
      "unknown-line": "One of the lines is no longer there. Reload the page.",
      "unknown-item": "One of the products is no longer there. Reload the page.",
      "unknown-transfer": "That transfer is not there. Reload the page.",
      "unknown-request": "That request is not there. Reload the page.",
      "not-on-its-way": "That transfer was already received or called back. Reload the page.",
      "request-closed": "That request was already answered. Reload the page.",
      "request-other-branch": "That request is between two other branches. Reload the page.",
      forbidden: "Your role does not include this. Sending takes Adjust stock; asking and receiving take that or Receive deliveries.",
    }[said] ??
    "That could not be done. Nothing was changed."
  );
}

// The products' names, read before the change: once the database refuses, its transaction can ask nothing more.
export async function namesOf(c: PoolClient, tenantId: string, lines: StockLineIn[]): Promise<Map<string, string>> {
  const r = await c.query(`select id::text, name from items where tenant_id = $1 and id = any($2::uuid[])`, [tenantId, lines.map((l) => l.item)]);
  return new Map((r.rows as { id: string; name: string }[]).map((x) => [x.id, x.name]));
}

// What one of these pages' forms does: the change in one transaction, then to a page with what happened. `run` returns
// where to go; a refusal comes back to `stay` in words.
export async function moved(stay: string, run: (c: PoolClient, ctx: TenantContext) => Promise<string>): Promise<never> {
  let to = stay;
  try {
    // what it takes is asked by what does it (lib/stock-between.ts, 0138), in the same transaction
    const ctx = await tenantContext();
    if (isSuspended(ctx)) throw new Error("This account is suspended. Nothing was changed.");
    to = await withTenant(ctx, (c) => run(c, ctx));
  } catch (e) {
    unstable_rethrow(e);
    const said = e instanceof Error ? e.message : "";
    const why =
      / /.test(said) && !(e as { code?: string }).code
        ? said
        : transferProblem(e, new Map(), "that branch");
    redirect(`${stay}${stay.includes("?") ? "&" : "?"}err=${encodeURIComponent(why)}`);
  }
  redirect(to);
}

// Every counted line, a product or one of its variants, with what each branch holds of it, by the branch's place in
// branch_list(). A limited login is told how many another branch has, never at what cost.
export async function sendOptions(c: PoolClient, tenantId: string) {
  return (
    await c.query(
      `with b as (select id, (n - 1)::text as n from branch_list() with ordinality as x(id, name, address, n)),
            h as (select s.item_id, s.variant_id, json_object_agg(b.n, s.qty) as at
                    from branch_stock() s join b on b.id = s.store_id where s.qty <> 0 group by s.item_id, s.variant_id)
       select i.id::text || coalesce(':' || v.id::text, '') as key, i.id as item, v.id as variant,
              i.name || coalesce(', ' || v.name, '') as label, coalesce(v.sku, i.sku) as sku, coalesce(v.barcode, i.barcode) as barcode,
              coalesce(h.at, '{}'::json) as at
         from items i
         left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
         left join item_variants v on v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null
         left join h on h.item_id = i.id and h.variant_id is not distinct from v.id
        where i.tenant_id = $1 and i.deleted_at is null and (i.track_stock or coalesce(c.is_stock, false))
        order by 4`,
      [tenantId],
    )
  ).rows as { key: string; item: string; variant: string | null; label: string; sku: string | null; barcode: string | null; at: Record<string, number> }[];
}
