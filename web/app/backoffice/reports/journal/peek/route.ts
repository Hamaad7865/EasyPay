import { requirePerm } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { salePaper } from "../../../receipts/paper";

// The paper behind a Receipt button on the sales journal, for the peek that pops out beside it (after Carfection's
// ReceiptPeek): a till receipt or refund as the receipt designer prints it, an invoice as a small paper. Read only,
// for both business types, and for whoever may see reports (the journal's own rule).

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  let ctx;
  try {
    ctx = await requirePerm("reports.view");
  } catch (e) {
    if (e && typeof e === "object" && "digest" in e) throw e; // a redirect to the sign-in page
    return new Response("You are not allowed to see this.", { status: 403 });
  }
  const asked = new URL(req.url).searchParams;
  const kind = asked.get("kind") ?? "";
  const id = asked.get("id") ?? "";
  if ((kind !== "receipt" && kind !== "invoice") || !UUID.test(id)) return new Response("Not found", { status: 404 });
  const got = await readTenant(ctx.tenantId, (c) => salePaper(c, ctx.tenantId, ctx.employeeId, kind, id, ctx.mode === "retail", true));
  if (got === "refused") return new Response("You are not allowed to see this.", { status: 403 });
  if (!got) return new Response("Not found", { status: 404 });
  return Response.json(got, { headers: { "Cache-Control": "private, max-age=30" } });
}
