import type { PoolClient } from "pg";
import { reportStart } from "@/lib/report";
import { invoiceSlip } from "@/lib/slips";
import type { Styled } from "@/lib/papers";
import { loadInvoice } from "../invoices/data";
import { openReceipt } from "./data";

// The paper of a till receipt or an invoice as a peek shows it (the Movements page's Document link and the sales
// journal's Receipt button share this one copy): a receipt as the receipt designer prints it, an invoice as the small
// paper `slips.ts` draws. Read only.

export type Paper = { title: string; paper: { lines: Styled[]; logo: string | null; logoAt: number | null; logoAlign: "left" | "center" | "right" } };
export const plain = (title: string, lines: Styled[]): Paper => ({ title, paper: { lines, logo: null, logoAt: null, logoAlign: "center" } });

// `reportsOnly`: the sales journal's rule, whoever may see reports. Without it (Movements), a receipt is also shown to
// whoever may correct or sign one, and an invoice to whoever manages invoices: a document the viewer could not open is
// not shown to them here either.
export async function salePaper(
  c: PoolClient, tenantId: string, employeeId: string, kind: "receipt" | "invoice", id: string, retail: boolean, reportsOnly = false,
): Promise<Paper | "refused" | null> {
  const { l, ok, s } = await reportStart(c, tenantId, employeeId);
  const may = reportsOnly
    ? { correct: false, sign: false, inv: false }
    : ((
        await c.query(`select has_perm($1, 'payment.correct') as correct, has_perm($1, 'sale.refund') as sign, has_perm($1, 'invoices.manage') as inv`, [employeeId])
      ).rows[0] as { correct: boolean; sign: boolean; inv: boolean });
  if (kind === "receipt") {
    if (!ok && !may.correct && !may.sign) return "refused";
    const o = await openReceipt(c, tenantId, id, s, l.stores, retail);
    return o ? { title: o.number, paper: o.paper } : null;
  }
  if (!ok && !may.inv) return "refused";
  const v = await loadInvoice(c, tenantId, id);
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
