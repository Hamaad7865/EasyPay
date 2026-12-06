// The little papers a movement's Document peek shows when the document is not a till receipt (a receipt peeks as the
// receipt designer's own paper): an invoice, a transfer, a delivery, a count. Each is a list of lines in the paper's
// fixed-width face, 48 across, the same as the Receipts pop-up draws, so every peek looks like one kind of thing.
// Pure: node web/lib/slips.test.mjs.
import { num, qty, type Styled, wrap } from "./papers";

export const WIDTH = 48;

const line = (t: string, o: Partial<Styled> = {}): Styled => ({ t, size: "normal", bold: false, align: "left", ...o });
export const rule = (): Styled => line("-".repeat(WIDTH));

// "left ........ right" on one line: the left is cut when the two would not fit
export function pair(left: string, right: string, bold = false): Styled {
  const room = WIDTH - right.length - 1;
  const l = left.length > room ? left.slice(0, Math.max(0, room)) : left;
  return line(l + " ".repeat(Math.max(1, WIDTH - l.length - right.length)) + right, { bold });
}

// a product's name and what it came to, the name wrapped under itself when it is long
function item(name: string, right: string): Styled[] {
  const parts = wrap(name, WIDTH - right.length - 1);
  const out = [pair(parts[0] ?? "", right)];
  for (const p of parts.slice(1)) out.push(line("  " + p));
  return out;
}

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 10);
};

export type SlipInvoice = {
  number: string; status: string; issued_on: string; buyer: string; due: string | null;
  lines: { kind: string; name: string; qty: number; unit_price: number }[];
  subtotal: number; discount_total: number; tax_total: number; total: number; paid: number;
};

// An invoice: its lines with what each came to, the figures the invoice keeps (they are not worked out again here),
// and what is paid and still due.
export function invoiceSlip(v: SlipInvoice, decimals: number): Styled[] {
  const m = (c: number) => num(c, decimals);
  const out: Styled[] = [line("INVOICE", { align: "center", bold: true, size: "tall" }), line(v.number, { align: "center", bold: true })];
  out.push(line(day(v.issued_on), { align: "center" }), line(v.buyer, { align: "center" }), rule());
  for (const l of v.lines) {
    if (l.kind === "heading") out.push(line(l.name, { bold: true }));
    else if (l.kind === "note") for (const p of wrap(l.name, WIDTH)) out.push(line(p));
    else out.push(...item(`${qty(l.qty)} x ${l.name}`, m(Math.floor((l.unit_price * l.qty + 500) / 1000))));
  }
  out.push(rule(), pair("Subtotal", m(v.subtotal)));
  if (v.discount_total) out.push(pair("Discount", "-" + m(v.discount_total)));
  if (v.tax_total) out.push(pair("VAT", m(v.tax_total)));
  out.push(pair("Total", m(v.total), true));
  if (v.status === "issued") {
    out.push(pair("Paid", m(v.paid)), pair("Due", m(Math.max(0, v.total - v.paid)), true));
    if (v.due) out.push(line("Due on " + day(v.due), { align: "right" }));
  } else {
    out.push(line("Draft: not issued", { align: "center" }));
  }
  return out;
}

// A document that moved stock and has no paper of its own to show: its number and date, a line or two about it, and
// what it moved (the movements written against it, quantities in thousandths).
export function movedSlip(title: string, number: string, when: string, about: string[], moved: { name: string; qty: number }[]): Styled[] {
  const out: Styled[] = [line(title.toUpperCase(), { align: "center", bold: true, size: "tall" }), line(number, { align: "center", bold: true }), line(day(when), { align: "center" })];
  for (const a of about) for (const p of wrap(a, WIDTH)) out.push(line(p, { align: "center" }));
  out.push(rule());
  for (const l of moved) out.push(...item(l.name, (l.qty > 0 ? "+" : "") + qty(l.qty)));
  if (moved.length === 0) out.push(line("Nothing moved.", { align: "center" }));
  return out;
}
