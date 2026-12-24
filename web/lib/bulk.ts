import { orderProblem } from "./orders";

// One supplier order for all branches (docs/superpowers/specs/2026-12-23-many-branches-design.md, section 9), in words
// and figures. Pure, so `node web/lib/bulk.test.mjs` can ask it. Quantities are thousandths.

export type BulkStatus = "draft" | "sent" | "cancelled";
export const BULK_STATUS: Record<BulkStatus, [string, string]> = {
  draft: ["Draft", "badge"],
  sent: ["Sent", "badge blue"],
  cancelled: ["Cancelled", "badge red"],
};

// `total` shared out by weight and never more to one than its weight: whole steps, what is left over going to who
// lost most by the rounding, then to the first in the list. Fifteen of the thirty ordered give each branch half.
export function share(total: number, weights: number[], step = 1000): number[] {
  const all = weights.reduce((a, w) => a + w, 0);
  if (total >= all) return [...weights];
  if (total <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / all);
  const out = exact.map((x) => Math.floor(x / step) * step);
  let left = total - out.reduce((a, x) => a + x, 0);
  const order = exact.map((x, i) => ({ i, lost: x - out[i] })).sort((a, b) => b.lost - a.lost || a.i - b.i);
  for (const { i } of order) {
    const more = Math.min(step, left, weights[i] - out[i]);
    if (more < step) continue;
    out[i] += more;
    left -= more;
  }
  return out;
}

// What to send on to each branch now, of one product that was delivered to one branch for all of them.
// asked: what each branch was ordered, the one it was delivered to (`hub`) included; sent: what already left for each;
// got: what has arrived; held: what the hub still holds, which is all it can send. Until everything has arrived each
// gets its share of what has, and the hub keeps its own.
export function splitNow(l: { asked: Map<string, number>; sent: Map<string, number>; got: number; held: number }, hub: string): Map<string, number> {
  const stores = [...l.asked.keys()];
  const asked = stores.map((s) => l.asked.get(s) ?? 0);
  // sold by the piece unless a part of one was ordered
  const step = asked.every((q) => q % 1000 === 0) ? 1000 : 1;
  const fair = share(l.got, asked, step);
  const due = stores.map((s, i) => (s === hub ? 0 : Math.max(0, fair[i] - (l.sent.get(s) ?? 0))));
  const now = share(Math.max(0, l.held), due, step);
  return new Map(stores.map((s, i) => [s, now[i]] as [string, number]).filter(([s]) => s !== hub));
}

// What the bulk order's functions refuse (migration 0163), as a sentence; the ones a purchase order has too are its own.
// Null for anything they did not say.
export function bulkProblem(code: string): string | null {
  switch (code) {
    case "forbidden":
      return "Your role does not include this. Ordering takes Receive deliveries; sending on to the branches takes Adjust stock.";
    case "company-only":
      return "An order for all branches is made by a login that works at every branch. Nothing was changed.";
    case "unknown-store":
      return "One of the branches on this order is no longer there. Take it off, or pick another.";
    case "split-changed":
      return "Some of this was sent on since you opened the page. Look at what is left, and send again.";
    case "not-open":
      return "This order is not open any more. Reload the page.";
    case "already-received":
      return "Something has already arrived for this order, so it cannot be cancelled as a whole. Open a branch's own order to cancel or close it.";
    case "bad-line":
      return "Every line needs a cost, and quantities of zero or more. Correct the ones marked.";
    default:
      // sending on refuses what a transfer refuses: more than is there
      return /^not-enough-stock:/.test(code) ? "There is less in stock than that at the branch it is sent from. Lower the quantities. Nothing was sent." : orderProblem(code);
  }
}
