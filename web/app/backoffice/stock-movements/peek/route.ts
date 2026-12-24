import { requirePerm } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { movedSlip } from "@/lib/slips";
import type { Styled } from "@/lib/papers";
import { plain, salePaper, type Paper } from "../../receipts/paper";

// The paper behind a Document link on the Movements page, for the peek that pops out beside it (after Carfection's
// ReceiptPeek): a till receipt as the receipt designer prints it, an invoice, a transfer, a delivery or a count as a
// small paper of their own. Read only. It answers to whoever may see stock and, for a receipt or an invoice, whoever
// may open that page: a document the viewer could not open is not shown to them here either.

export const dynamic = "force-dynamic";

const KINDS = ["receipt", "invoice", "transfer", "delivery", "count"];
const DAY = `(select timezone from stores where tenant_id = $1 and id = first_store($1))`;

export async function GET(req: Request) {
  let ctx;
  try {
    ctx = await requirePerm("stock.view");
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e) throw e; // a redirect to the sign-in page
    return new Response("You are not allowed to see this.", { status: 403 });
  }
  if (ctx.mode !== "retail") return new Response("Not found", { status: 404 });
  const asked = new URL(req.url).searchParams;
  const kind = asked.get("kind") ?? "";
  const id = asked.get("id") ?? "";
  if (!KINDS.includes(kind) || !UUID.test(id)) return new Response("Not found", { status: 404 });

  const got = await readTenant(ctx, async (c): Promise<Paper | "refused" | null> => {
    const t = ctx.tenantId;
    const moved = async (where: string) =>
      (
        await c.query(
          `select i.name || coalesce(', ' || v.name, '') as name, m.qty
             from stock_movements m join items i on i.tenant_id = m.tenant_id and i.id = m.item_id
             left join item_variants v on v.tenant_id = m.tenant_id and v.id = m.variant_id
            where m.tenant_id = $1 and m.ref_id = $2 and m.deleted_at is null and ${where}
            order by i.name, v.name`,
          [t, id],
        )
      ).rows as { name: string; qty: number }[];

    if (kind === "receipt" || kind === "invoice") return salePaper(c, t, ctx.employeeId, kind, id, true);

    if (kind === "transfer") {
      const r = (
        await c.query(
          `select x.number, (x.created_at at time zone ${DAY})::date::text as day, a.name as from_name, b.name as to_name, x.note
             from stock_transfers x join branch_list() a on a.id = x.from_store
             join branch_list() b on b.id = x.to_store
            where x.tenant_id = $1 and x.id = $2 and x.deleted_at is null`,
          [t, id],
        )
      ).rows[0];
      if (!r) return null;
      // what was sent, from its own lines: the other branch's movements are not there for someone limited to this one
      const sent = (
        await c.query(
          `select i.name || coalesce(', ' || v.name, '') as name, l.qty
             from stock_transfer_lines l join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
             left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
            where l.tenant_id = $1 and l.transfer_id = $2 order by i.name, v.name`,
          [t, id],
        )
      ).rows as { name: string; qty: number }[];
      return plain(r.number, movedSlip("Transfer", r.number, r.day, [`${r.from_name} to ${r.to_name}`, ...(r.note ? [r.note] : [])], sent));
    }

    if (kind === "delivery") {
      const r = (
        await c.query(
          `select d.number, d.arrived_on::text as day, s.name as supplier, d.invoice_no, d.note
             from deliveries d left join suppliers s on s.tenant_id = d.tenant_id and s.id = d.supplier_id
            where d.tenant_id = $1 and d.id = $2 and d.deleted_at is null`,
          [t, id],
        )
      ).rows[0];
      if (!r) return null;
      const about = [...(r.supplier ? [r.supplier] : []), ...(r.invoice_no ? ["Supplier invoice " + r.invoice_no] : []), ...(r.note ? [r.note] : [])];
      return plain(r.number, movedSlip("Delivery", r.number, r.day, about, await moved(`m.ref_type = 'delivery'`)));
    }

    const r = (
      await c.query(
        `select k.number, k.title, (k.created_at at time zone ${DAY})::date::text as day
           from stock_counts k where k.tenant_id = $1 and k.id = $2 and k.deleted_at is null`,
        [t, id],
      )
    ).rows[0];
    if (!r) return null;
    return plain(r.number, movedSlip("Stock count", r.number, r.day, [r.title], await moved(`m.ref_type = 'count'`)));
  });

  if (got === "refused") return new Response("You are not allowed to see this.", { status: 403 });
  if (!got) return new Response("Not found", { status: 404 });
  return Response.json(got, { headers: { "Cache-Control": "private, max-age=30" } });
}
