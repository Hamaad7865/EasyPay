import { isLow, suggestedQty } from "./stock";

// Which branch could send what to which, for the products a branch is low on (Restock branches, the many-branches
// spec, section 5). Pure, so `node web/lib/restock-plan.test.mjs` can ask it. Quantities are thousandths.
//
// A branch needs a line when what it holds, with what is already coming, is at or under its own reorder level; it is
// short of what a purchase order would buy it (suggestedQty). A branch can spare what it holds above its reorder
// level, or, with no level set, above what it sold in the last 30 days: a warehouse that sells nothing can spare
// it all. Whole units leave, since nobody sends a third of a box because the sum came to one.

export type RestockLine = { store: string; key: string; qty: number; reorderPoint: number | null; reorderQty: number | null; coming: number; sold30: number };
export type Move = { from: string; to: string; key: string; qty: number };
export type Short = { store: string; key: string; have: number; qty: number };

export const needOf = (l: RestockLine): number => {
  const have = l.qty + l.coming;
  return isLow(have, l.reorderPoint) ? suggestedQty(have, l.reorderPoint!, l.reorderQty) : 0;
};
export const spareOf = (l: RestockLine): number => {
  if (isLow(l.qty, l.reorderPoint)) return 0;
  const over = l.qty - (l.reorderPoint ?? Math.max(l.sold30, 0));
  return over > 0 ? Math.floor(over / 1000) * 1000 : 0;
};

export function plan(lines: RestockLine[]): { moves: Move[]; short: Short[] } {
  const byKey = new Map<string, RestockLine[]>();
  for (const l of lines) byKey.set(l.key, [...(byKey.get(l.key) ?? []), l]);
  const moves: Move[] = [];
  const short: Short[] = [];
  // the pairs a van already goes between, so a second product rides along rather than from somewhere else
  const pairs = new Set<string>();
  for (const key of [...byKey.keys()].sort()) {
    const at = byKey.get(key)!;
    const spare = new Map(at.map((l) => [l.store, spareOf(l)]));
    // the emptiest shelf is served first
    const needs = at
      .map((l) => ({ l, need: needOf(l), have: l.qty + l.coming }))
      .filter((n) => n.need > 0)
      .sort((a, b) => a.have - b.have || b.need - a.need || a.l.store.localeCompare(b.l.store));
    for (const n of needs) {
      let left = n.need;
      while (left > 0) {
        const givers = [...spare].filter(([s, q]) => q > 0 && s !== n.l.store);
        if (givers.length === 0) break;
        const all = left;
        // one that covers it all before one that does not; then one already going there; then who has most
        givers.sort(
          ([a, x], [b, y]) =>
            Number(y >= all) - Number(x >= all) || Number(pairs.has(b + ">" + n.l.store)) - Number(pairs.has(a + ">" + n.l.store)) || y - x || a.localeCompare(b),
        );
        const [from, q] = givers[0];
        const qty = Math.min(q, left);
        spare.set(from, q - qty);
        pairs.add(from + ">" + n.l.store);
        moves.push({ from, to: n.l.store, key, qty });
        left -= qty;
      }
      if (left > 0) short.push({ store: n.l.store, key, have: n.have, qty: left });
    }
  }
  return { moves, short };
}
