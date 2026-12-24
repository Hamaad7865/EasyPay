import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID } from "@/lib/action";
import { branches, everyBranchOf, pickedOf } from "@/lib/branch";
import { fillFor } from "@/lib/restock";
import { askForStock } from "@/lib/stock-between";
import { linesOf, moved, sendOptions } from "@/lib/transfers";
import { Empty, Flash, one, PageHead, type Search } from "../../../ui";
import { TransferForm } from "../../form";

const LIST = "/backoffice/transfers";
const PATH = `${LIST}/requests/new`;

async function ask(f: FormData) {
  "use server";
  await moved(PATH, async (c, ctx) => {
    const lines = linesOf(f, "Add what you need first.");
    const id = (k: string) => (UUID.test(String(f.get(k) ?? "")) ? String(f.get(k)) : null);
    const made = await askForStock(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, {
      for: id("to"), from: id("from"), lines, note: String(f.get("note") ?? "").trim().slice(0, 200) || null,
    });
    return `${LIST}/requests/${made.id}`;
  });
}

// A branch that is short asks another for what it needs. The page says which branches have each product, so nobody
// has to ring round. `fill`: from and to, as Restock branches links here.
export default async function NewRequest({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const [fillFrom, fillTo] = one(sp.fill).split(":");
  const d = await readTenant(ctx, async (c) => {
    const mine = await branches(c, ctx.tenantId);
    const every = await everyBranchOf(c);
    const filling = every.some((b) => b.id === fillFrom) && mine.some((b) => b.id === fillTo) && fillFrom !== fillTo;
    const may = (await c.query(`select has_perm($1, 'stock.adjust') or has_perm($1, 'stock.receive') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
    return { mine, every, filling, lines: may && filling ? await fillFor(c, fillFrom, fillTo) : [], picked: await pickedOf(mine), may, options: may ? await sendOptions(c, ctx.tenantId) : [] };
  });
  const head = (
    <PageHead title="Ask a branch for stock" lede="Say what you need and who should send it. Nothing moves yet: the other branch sends it, or says why not.">
      <Link href={LIST} className="btn btn-quiet">All transfers</Link>
    </PageHead>
  );
  if (!d.may || d.every.length < 2 || d.mine.length === 0) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title={!d.may ? "Your role cannot ask for stock" : "There is no other branch to ask"}>
          {!d.may ? "Asking takes Receive deliveries or Adjust stock, under Roles and permissions." : "EasyPay adds a branch when you open one."}
        </Empty>
      </div>
    );
  }
  const forStore = d.filling ? fillTo : d.picked?.id ?? d.mine[0].id;
  return (
    <div>
      {head}
      <Flash sp={sp} />
      <TransferForm
        mode="ask"
        action={ask}
        branches={d.every.map((b) => ({ id: b.id, name: b.name }))}
        mine={d.mine.map((b) => b.id)}
        from={d.filling ? fillFrom : d.every.find((b) => b.id !== forStore)!.id}
        to={forStore}
        options={d.options}
        lines={d.lines}
      />
    </div>
  );
}
