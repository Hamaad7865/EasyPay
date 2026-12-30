import { requirePerm } from "@/lib/tenant";
import { readShared } from "@/lib/db";
import { loadSettings, money } from "@/lib/settings";
import { canView, clock, fmtDay, lists, today } from "@/lib/report";
import { matches, overdueLabel, owing, sumOwed, whoOwes } from "@/lib/owed";
import { owedPdf } from "@/lib/owed-pdf";

// "Print who owes what" on Finance > Accounts: the page's own list, through the same reader and the same search
// (?q=), as an A4 file. For whoever may see the page.

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  let ctx;
  try {
    ctx = await requirePerm("reports.view");
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e) throw e; // a redirect to the sign-in page
    return new Response("You are not allowed to see this.", { status: 403 });
  }
  if (ctx.mode !== "retail") return new Response("Not found", { status: 404 });
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 60);
  const got = await readShared(ctx, async (c) => {
    if (!(await canView(c, ctx.employeeId))) return null;
    const s = await loadSettings(c, ctx.tenantId);
    const name = (await c.query(`select name from tenants where id = $1`, [ctx.tenantId])).rows[0].name as string;
    return { s, name, tz: (await lists(c, ctx.tenantId)).tz, owed: await whoOwes(c, ctx.tenantId, s.accountDays) };
  });
  if (!got) return new Response("You are not allowed to see this.", { status: 403 });
  const { s, name, tz } = got;
  const m = (v: number) => money(v, s.decimals);
  const list = owing(got.owed).filter((d) => matches(q, d.name, d.phone));
  const sum = sumOwed(list);
  const day = today(tz);
  const bytes = await owedPdf({
    business: name,
    asAt: fmtDay(day),
    filter: q || undefined,
    tiles: [
      { label: "Total owed", value: m(sum.total) },
      { label: "Customers owing", value: String(list.length) },
      { label: overdueLabel(s.accountDays, sum.anyInvoice), value: m(sum.overdue) },
    ],
    customers: list.map((d) => {
      const n = d.docs.filter((x) => x.owed > 0).length;
      return {
        name: d.name,
        phone: d.phone,
        says: [`${n} open`, d.overdue > 0 ? `${m(d.overdue)} overdue` : ""].filter(Boolean).join(" · "),
        late: d.overdue > 0,
        balance: m(d.balance),
        docs: d.docs.map((x) => ({
          ref: x.kind === "invoice" ? `Invoice ${x.number}` : x.number,
          day: fmtDay(x.day),
          age: x.owed < 0 ? "paid over" : `${x.age} ${x.age === 1 ? "day" : "days"}${x.overdue ? ", overdue" : ""}`,
          late: x.overdue,
          amount: m(x.owed),
        })),
      };
    }),
    total: m(sum.total),
    made: clock(tz)(new Date().toISOString()),
  });
  return new Response(bytes as BodyInit, {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="who-owes-what-${day}.pdf"`, "Cache-Control": "private, no-store" },
  });
}
