// The rules behind the back office's data table (after EasyUI's Data Table, app/backoffice/eu/data-table.tsx): search,
// sort, paging, the chips' subtotals and ticking a range of rows. Pure, with no imports, so `node web/lib/data-table.test.mjs`
// can ask it.

export type DtRow = {
  id: string;
  search: string; // everything a search looks in, lower case
  sort: Record<string, string | number | null>; // what each sortable column sorts by
  group: string; // the chip it falls under (the way it was paid)
  amount: number; // cents, what ticking it adds up
};

// every word typed must be somewhere in the row, in any order
export function searchRows<T extends { search: string }>(rows: T[], q: string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length === 0 ? rows : rows.filter((r) => words.every((w) => r.search.includes(w)));
}

export type Sort = { key: string | null; dir: "asc" | "desc" };

// numbers by value, text without regard to case; a row with nothing there goes last whichever way; equal rows stay as given
export function sortRows<T extends { sort: Record<string, string | number | null> }>(rows: T[], key: string | null, dir: "asc" | "desc"): T[] {
  if (!key) return rows;
  const sign = dir === "asc" ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: r.sort[key] ?? null }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { sensitivity: "base" });
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map((x) => x.r);
}

// a column's first press sorts one way (`first`), the next the other way, the third takes the sort off
export function toggleSort(now: Sort, key: string, first: "asc" | "desc"): Sort {
  if (now.key !== key) return { key, dir: first };
  const other = first === "asc" ? "desc" : "asc";
  return now.dir === first ? { key, dir: other } : { key: null, dir: "asc" };
}

export function pageOf(total: number, page: number, size: number): { page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, page), pages);
  return { page: p, pages, from: total === 0 ? 0 : (p - 1) * size, to: Math.min(total, p * size) };
}

// each chip with how many rows it holds and what they come to, the biggest first
export function groupTotals(rows: { group: string; amount: number }[]): { group: string; n: number; cents: number }[] {
  const m = new Map<string, { group: string; n: number; cents: number }>();
  for (const r of rows) {
    const g = m.get(r.group) ?? { group: r.group, n: 0, cents: 0 };
    g.n += 1;
    g.cents += r.amount;
    m.set(r.group, g);
  }
  return [...m.values()].sort((a, b) => b.cents - a.cents || a.group.localeCompare(b.group));
}

// shift-click: the rows between two, whichever is first; a row not in the list (filtered away) is just itself
export function rangeIds(ids: string[], a: string, b: string): string[] {
  const i = ids.indexOf(a), j = ids.indexOf(b);
  if (i < 0 || j < 0) return [b];
  return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
}

export function pickedTotal(rows: { id: string; amount: number }[], picked: Set<string>): { n: number; cents: number } {
  let n = 0, cents = 0;
  for (const r of rows) if (picked.has(r.id)) { n++; cents += r.amount; }
  return { n, cents };
}
