import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { branches, everyBranchOf, pickedOf } from "@/lib/branch";
import { fillFor } from "@/lib/restock";
import { sendTransfer } from "@/lib/stock-between";
import { linesOf, moved, namesOf, sendOptions, transferProblem } from "@/lib/transfers";
import { Empty, Flash, one, PageHead, type Search } from "../../ui";
import { TransferForm } from "../form";

const LIST = "/backoffice/transfers";
const PATH = `${LIST}/new`;

// Sent: it leaves From now, and To receives it (sendTransfer, lib/stock-between.ts). Or in one step, when whoever sends it
// works at both branches and says it is there already (stock_transfer, 0138). Then its note opens.
async function send(f: FormData) {
  "use server";
  const request = String(f.get("request") ?? "");
  const asked = UUID.test(request) ? request : null;
  await moved(asked ? `${PATH}?request=${asked}` : PATH, async (c, ctx) => {
    const lines = linesOf(f, "Add what is sent first.");
    const id = (k: string) => (UUID.test(String(f.get(k) ?? "")) ? String(f.get(k)) : null);
    const [from, to] = [id("from"), id("to")];
    const names = await namesOf(c, ctx.tenantId, lines);
    const fromName = (await everyBranchOf(c)).find((b) => b.id === from)?.name ?? "that branch";
    const note = String(f.get("note") ?? "").trim().slice(0, 200) || null;
    // a form that does not say (one opened before 0161) means what it always meant
    const there = String(f.get("how") ?? "there") === "there" && !asked && (await branches(c, ctx.tenantId)).some((b) => b.id === to);
    try {
      const id = there
        ? (await c.query(`select stock_transfer($1, $2, $3, $4, $5::jsonb, $6) as id`, [ctx.tenantId, ctx.employeeId, from, to, JSON.stringify(lines), note])).rows[0].id
        : (await sendTransfer(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, { from, to, lines, note, request: asked })).id;
      return `${LIST}/${id}`;
    } catch (e) {
      throw new Error(transferProblem(e, names, fromName));
    }
  });
}

type Asked = { id: string; number: string; from_store: string; for_store: string; note: string | null; status: string };

// `request`: the request it answers, whose lines it starts from. `fill`: from and to, as Restock branches links here,
// starting with what that page suggests for the two.
export default async function NewTransfer({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const request = UUID.test(one(sp.request)) ? one(sp.request) : null;
  const [fillFrom, fillTo] = one(sp.fill).split(":");
  const d = await readTenant(ctx, async (c) => {
    const mine = await branches(c, ctx.tenantId);
    const every = await everyBranchOf(c);
    const picked = await pickedOf(mine);
    const may = (await c.query(`select has_perm($1, 'stock.adjust') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
    const asked = request
      ? ((await c.query(`select id, number, from_store, for_store, note, status from stock_requests where tenant_id = $1 and id = $2 and deleted_at is null`, [ctx.tenantId, request])).rows[0] as Asked | undefined)
      : undefined;
    const filling = !asked && fillFrom && mine.some((b) => b.id === fillFrom) && every.some((b) => b.id === fillTo) && fillFrom !== fillTo;
    const lines = asked
      ? ((
          await c.query(`select item_id::text || coalesce(':' || variant_id::text, '') as key, qty from stock_request_lines where tenant_id = $1 and request_id = $2`, [ctx.tenantId, asked.id])
        ).rows as { key: string; qty: number }[])
      : filling
        ? await fillFor(c, fillFrom, fillTo)
        : [];
    return { mine, every, picked, may, asked, filling, lines, options: may ? await sendOptions(c, ctx.tenantId) : [] };
  });
  const head = (
    <PageHead title="New transfer" lede="Stock sent from one branch to another, at the sending branch's cost. It is not a sale: no receipt, no tax.">
      <Link href={LIST} className="btn btn-quiet">All transfers</Link>
    </PageHead>
  );
  if (d.every.length < 2 || d.mine.length === 0) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title={d.every.length < 2 ? "This account has one branch" : "You work at no branch"}>Stock is sent between branches. EasyPay adds a branch when you open one.</Empty>
      </div>
    );
  }
  if (!d.may) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title="Your role cannot send stock">Sending stock takes Adjust stock, under Roles and permissions.</Empty>
      </div>
    );
  }
  if (d.asked && (d.asked.status !== "open" || !d.mine.some((b) => b.id === d.asked!.from_store))) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title={d.asked.status !== "open" ? `Request ${d.asked.number} was already answered` : `Request ${d.asked.number} is for another branch to answer`}>
          <Link href={`${LIST}/requests/${d.asked.id}`}>See the request</Link>
        </Empty>
      </div>
    );
  }
  return (
    <div>
      {head}
      <Flash sp={sp} />
      {d.asked && <p className="note">This answers request {d.asked.number}{d.asked.note ? `: ${d.asked.note}` : ""}. Change what you cannot send, and take off what you do not have.</p>}
      {d.filling && d.lines.length > 0 && <p className="note">Filled with what Restock branches suggests for these two. Change it as you need.</p>}
      <TransferForm
        action={send}
        branches={d.every.map((b) => ({ id: b.id, name: b.name }))}
        mine={d.mine.map((b) => b.id)}
        from={d.asked?.from_store ?? (d.filling ? fillFrom : (d.picked?.id ?? d.mine[0].id))}
        to={d.asked?.for_store ?? (d.filling ? fillTo : undefined)}
        options={d.options}
        lines={d.lines}
        request={d.asked?.id ?? null}
      />
    </div>
  );
}
