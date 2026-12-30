// How a payment is put on what was ticked, and what the form says was owed: pure, so `node web/lib/settle-split.test.mjs`
// can ask it. Money is whole cents.

export type Ticked = { kind: "bill" | "invoice"; id: string; owed: number };

const TICK = /^(bill|invoice):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d{1,15})$/i;
export const tickOf = (d: { kind: string; id: string; owed: number }) => `${d.kind}:${d.id}:${d.owed}`;

// the ticks as the form sent them; null when one is not a tick, or one is there twice
export function readTicks(values: string[]): Ticked[] | null {
  const out: Ticked[] = [];
  for (const v of values) {
    const m = TICK.exec(v);
    if (!m || Number(m[3]) <= 0 || out.some((t) => t.id === m[2].toLowerCase())) return null;
    out.push({ kind: m[1].toLowerCase() as Ticked["kind"], id: m[2].toLowerCase(), owed: Number(m[3]) });
  }
  return out;
}

// the amount over the papers, the oldest first: each is paid off before the next is touched
export function spread<T extends { owed: number }>(docs: T[], amount: number): (T & { take: number })[] {
  let left = amount;
  const out: (T & { take: number })[] = [];
  for (const d of docs) {
    const take = Math.min(left, d.owed);
    if (take <= 0) continue;
    out.push({ ...d, take });
    left -= take;
  }
  return out;
}

// how an invoice names a payment made by one of the shop's payment types
export function invoiceMethod(kind: string, name: string): "bank" | "cheque" | "cash" | "card" | "mobile" | "other" {
  if (kind === "cash") return "cash";
  if (/ch[eè]que/i.test(name)) return "cheque";
  if (/bank|transfer|virement/i.test(name)) return "bank";
  if (kind === "card") return "card";
  if (kind === "wallet" || kind === "qr" || /juice|mobile|blink|my\.?t/i.test(name)) return "mobile";
  return "other";
}
