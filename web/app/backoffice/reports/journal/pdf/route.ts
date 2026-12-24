import { requirePerm } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { hasPremium } from "@/lib/plan";
import { money } from "@/lib/settings";
import { fmtDay, reportStart, today } from "@/lib/report";
import { journalData } from "@/lib/journal-db";
import { buildJournal, compareRange } from "@/lib/journal";
import { parseParams } from "@/lib/journal-params";
import { journalPdf, journalTables } from "@/lib/journal-pdf";
import { pickedOf } from "@/lib/branch";
import { tillName, tillOf } from "@/lib/tills";

// The sales journal as a filed A4 file (after Carfectionist's "PDF file"). It reads the SAME address as the page, through
// the same reader, so a file always matches the view it was made from; and it answers to the page's own rules: whoever
// may see reports, on Premium or the trial.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  let ctx;
  try {
    ctx = await requirePerm("reports.view");
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e) throw e; // a redirect to the sign-in page
    return new Response("You are not allowed to see this.", { status: 403 });
  }
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const shop = ctx.mode === "retail";
  const got = await readTenant(ctx, async (c) => {
    const { l, ok, s } = await reportStart(c, ctx.tenantId, ctx.employeeId);
    const t = (await c.query(`select name, plan from tenants where id = $1`, [ctx.tenantId])).rows[0] as { name: string; plan: string | null };
    if (!ok || !hasPremium(t.plan)) return null;
    const br = (await pickedOf(l.stores))?.id ?? null;
    const { range: { from, to }, cmp, filters: asked } = parseParams(sp, today(l.tz));
    const till = tillOf(sp, l.tills, br);
    const filters = { ...asked, device: till ?? undefined };
    // where it is of, when that is not the whole business: the branch, and the till
    const one = l.tills.find((x) => x.id === till);
    const branch = l.stores.length > 1 ? l.stores.find((b) => b.id === (br ?? one?.store_id))?.name : undefined;
    const place = [branch, one && tillName(one, l.tills)].filter(Boolean).join(", ");
    const data = await journalData(c, ctx.tenantId, from, to, shop, br, till);
    const label = shop ? `Sales [${t.name}]` : undefined;
    const j = buildJournal({ ...data, filters, shopLabel: label });
    const range = compareRange(cmp, { from, to });
    const prior = range ? buildJournal({ ...(await journalData(c, ctx.tenantId, range.from, range.to, shop, br, till)), filters, shopLabel: label }) : null;
    return { s, t, place, from, to, j, prior, range, deposits: data.deposits };
  });
  if (!got) return new Response("The sales journal comes with Premium, and needs a role that sees reports.", { status: 403 });

  const { s, t, place, from, to, j, prior, range } = got;
  const m = (v: number) => money(v, s.decimals);
  const days = (a: string, b: string) => (a === b ? fmtDay(a) : `${fmtDay(a)} to ${fmtDay(b)}`);
  const bytes = await journalPdf({
    business: place ? `${t.name}, ${place}` : t.name,
    days: days(from, to),
    compared: range ? days(range.from, range.to) : undefined,
    basis: "Cash basis: every figure is money received in these days, not invoices issued. A sale on a customer's account counts the day it is paid.",
    tiles: [
      { label: "Sales that took money", value: String(j.bills) },
      { label: "Total received incl. tax", value: m(j.incl), note: `Average ${m(j.avg)}` },
      { label: "Customers", value: String(j.clients), note: j.clients ? `${m(j.clientIncl)} received` : "No named customer" },
    ],
    tables: journalTables(j, prior, m, shop ? got.deposits : undefined),
    made: new Date().toISOString().slice(0, 16).replace("T", " "),
  });
  return new Response(bytes as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="sales-journal-${from}_${to}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
