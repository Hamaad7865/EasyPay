import { requirePerm } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { reportStart } from "@/lib/report";
import { invoiceSlip, movedSlip } from "@/lib/slips";
import type { Styled } from "@/lib/papers";
import { loadInvoice } from "../../invoices/data";
import { openReceipt } from "../../receipts/data";

// The paper behind a Document link on the Movements page, for the peek that pops out beside it (after Carfection's
// ReceiptPeek): a till receipt as the receipt designer prints it, an invoice, a transfer, a delivery or a count as a
// small paper of their own. Read only. It answers to whoever may see stock and, for a receipt or an invoice, whoever
// may open that page: a document the viewer could not open is not shown to them here either.

export const dynamic = "force-dynamic";

type Paper = { title: string; paper: { lines: Styled[]; logo: string | null; logoAt: number | null; logoAlign: "left" | "center" | "right" } };
const plain = (title: string, lines: Styled[]): Paper => ({ title, paper: { lines, logo: null, logoAt: null, logoAlign: "center" } });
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

  const got = await readTenant(ctx.tenantId, async (c): Promise<Paper | "refused" | null> => {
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

    if (kind === "receipt" || kind === "invoice") {
      const { l, ok, s } = await reportStart(c, t, ctx.employeeId);
      const may = (
        await c.query(`select has_perm($1, 'payment.correct') as correct, has_perm($1, 'sale.refund') as sign, has_perm($1, 'invoices.manage') as inv`, [ctx.employeeId])
      ).rows[0] as { correct: boolean; sign: boolean; inv: boolean };
      if (kind === "receipt") {
        if (!ok && !may.correct && !may.sign) return "refused";
        const o = await openReceipt(c, t, id, s, l.stores, true);
        return o ? { title: o.number, paper: o.paper } : null;
      }
      if (!ok && !may.inv) return "refused";
      const v = await loadInvoice(c, t, id);
      if (!v || !v.number) return null;
      return plain(
        v.number,
        invoiceSlip(
          {
            number: v.number, status: v.status, issued_on: v.issued_on, buyer: v.buyer_name, due: v.due,
            lines: v.lines, subtotal: v.subtotal, discount_total: v.discount_total, tax_total: v.tax_total, total: v.total, paid: v.paid,
          },
          s.decimals,
        ),
      );
    }

    if (kind === "transfer") {
      const r = (
        await c.query(
          `select x.number, (x.created_at at time zone ${DAY})::date::text as day, a.name as from_name, b.name as to_name, x.note
             from stock_transfers x join stores a on a.tenant_id = x.tenant_id and a.id = x.from_store
             join stores b on b.tenant_id = x.tenant_id and b.id = x.to_store
            where x.tenant_id = $1 and x.id = $2 and x.deleted_at is null`,
          [t, id],
        )
      ).rows[0];
      if (!r) return null;
      // what was sent: the quantities that left the first branch
      const sent = (await moved(`m.ref_type = 'transfer' and m.reason = 'transfer_out'`)).map((x) => ({ name: x.name, qty: -x.qty }));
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
