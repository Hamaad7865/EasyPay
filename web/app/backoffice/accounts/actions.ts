"use server";

import { revalidatePath } from "next/cache";
import { act, Refused, text, UUID, uuid } from "@/lib/action";
import { branches, pickedOf, workingBranch } from "@/lib/branch";
import { parseRs } from "@/lib/money";
import { loadSettings, money } from "@/lib/settings";
import { settleAccount } from "@/lib/settle";
import { readTicks } from "@/lib/settle-split";

// Settle account, on a customer's page and on their account. Whoever sees the page (See reports) reaches it; taking
// payment, and paying invoices, are asked of the role inside (lib/settle.ts).
export async function settle(f: FormData) {
  const customer = String(f.get("customer") ?? "");
  const from = f.get("from") === "customer" ? "customers" : "accounts";
  const back = UUID.test(customer) ? `/backoffice/${from}/${customer}` : "/backoffice/accounts";
  await act("reports.view", back, async (c, ctx) => {
    const amount = parseRs(String(f.get("amount") ?? ""));
    if (amount === null || amount <= 0) throw new Refused("Type the amount received, in rupees.");
    const ticked = readTicks(f.getAll("doc").map(String));
    if (!ticked) throw new Refused("That could not be read. Reload the page and try again.");
    const all = await branches(c, ctx.tenantId);
    const r = await settleAccount(c, ctx, {
      payment: uuid(f, "payment"), customer: uuid(f, "customer"), ticked, amount, type: uuid(f, "type"), reference: text(f, "reference", 120),
      store: workingBranch(all, await pickedOf(all))?.id ?? null,
    });
    revalidatePath("/backoffice/accounts");
    const s = await loadSettings(c, ctx.tenantId);
    if (r.replayed) return `This payment was already recorded, as ${r.number}. It was not recorded twice.`;
    return `${money(r.amount, s.decimals)} received${r.number ? `, payment ${r.number}` : ""}. ${r.left > 0 ? `${money(r.left, s.decimals)} is still owed on what you ticked.` : "Everything you ticked is settled."}`;
  });
}
