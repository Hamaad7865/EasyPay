import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Journal } from "./journal";

// The sales journal as a filed A4 report (Carfectionist's "PDF file"), made here with pdf-lib and its own Helvetica, the
// way the mail worker makes the Z report PDF: nothing is loaded and nothing is fetched. The tables come from the same
// Journal the screen shows, through one function (journalTables) that a test holds to the figures, so the file cannot say
// something the page does not. Helvetica has the Western European letters only: any other is written without its accent.

export type PdfRow = { label: string; cells: string[]; note?: string };
export type PdfTable = { title: string; head: string[]; rows: PdfRow[]; total?: PdfRow; notes?: string[] };

export type PdfInput = {
  business: string;
  days: string; // "6 Dec 2026" or "1 Dec 2026 to 5 Dec 2026"
  compared?: string; // the days compared with, when there is a comparison
  basis: string;
  tiles: { label: string; value: string; note?: string }[];
  tables: PdfTable[];
  made: string;
};

const pct = (now: number, prev: number): string => {
  if (prev === 0) return now === 0 ? "0.0%" : "new";
  const p = ((now - prev) / Math.abs(prev)) * 100;
  return `${p > 0 ? "+" : p < 0 ? "-" : ""}${Math.abs(p).toFixed(1)}%`;
};

// Every table of the journal, written. `m` writes a sum of money; `prior` is the comparison period's journal.
export function journalTables(j: Journal, prior: Journal | null, m: (cents: number) => string, deposits?: { taken: number; back: number }): PdfTable[] {
  const was = (now: number, prev: number | undefined): string[] => (prior ? [`${m(prev ?? 0)}  ${pct(now, prev ?? 0)}`] : []);
  const find = <T extends { label: string }>(rows: T[] | undefined, l: string) => rows?.find((r) => r.label === l);
  const merged = <T extends { label: string }>(now: T[], prev: T[] | undefined, zero: (l: string) => T) => (prev ? [...now, ...prev.filter((p) => !now.some((x) => x.label === p.label)).map((p) => zero(p.label))] : now);
  const before = prior ? ["Before"] : [];
  const qty = (q: number) => (Number.isInteger(q / 1000) ? String(q / 1000) : (q / 1000).toFixed(2));
  const out: PdfTable[] = [];

  out.push({
    title: "Sale methods",
    head: ["Sale method", "Sales", "Excl. tax", "Incl. tax", ...before],
    rows: merged(j.methods, prior?.methods, (label) => ({ label, n: 0, excl: 0, incl: 0 })).map((r) => ({ label: r.label, cells: [String(r.n), m(r.excl), m(r.incl), ...was(r.incl, find(prior?.methods, r.label)?.incl)] })),
    total: { label: "Total", cells: [String(j.bills), m(j.excl), m(j.incl), ...was(j.incl, prior?.incl)] },
  });

  out.push({
    title: "Taxes",
    head: ["Label", "Rate", "Tax", "Discount", "Excl. tax", "Incl. tax", ...before],
    rows: j.taxes.map((r) => ({ label: r.name, cells: [r.pct, m(r.tax), r.discount ? m(r.discount) : "-", m(r.excl), m(r.incl), ...was(r.incl, find(prior?.taxes, r.label)?.incl)] })),
    total: { label: "Total", cells: ["", m(j.vat), j.taxes.some((t) => t.discount) ? m(j.taxes.reduce((a, t) => a + t.discount, 0)) : "-", m(j.excl), m(j.incl), ...was(j.incl, prior?.incl)] },
  });

  const notes: string[] = [];
  if (j.earlier !== 0) notes.push(`Of which ${m(j.earlier)} paid on sales made before these days (already in the total).`);
  if (j.onAccount !== 0) notes.push(`On account, not yet paid: ${m(j.onAccount)} of ${m(j.sold)} sold (not in the total).`);
  if (deposits && (deposits.taken !== 0 || deposits.back !== 0)) notes.push(`Deposits: ${m(deposits.taken)} taken and ${m(deposits.back)} given back, not in these figures.`);
  out.push({
    title: "Payments",
    head: ["Payment method", "Quantity", "Amount", ...before],
    rows: j.payments.map((p) => ({ label: p.label, cells: [String(p.n), m(p.cents), ...was(p.cents, find(prior?.payments, p.label)?.cents)] })),
    total: { label: "Total", cells: ["", m(j.received), ...was(j.received, prior?.received)] },
    notes,
  });

  out.push({
    title: "Categories",
    head: ["Category", "Quantity", "%", "Excl. tax", "Incl. tax", ...before],
    rows: merged(j.categories, prior?.categories, (label) => ({ label, qty: 0, pct: 0, excl: 0, incl: 0 })).map((r) => ({ label: r.label, cells: [qty(r.qty), `${r.pct.toFixed(2)}%`, m(r.excl), m(r.incl), ...was(r.incl, find(prior?.categories, r.label)?.incl)] })),
    total: { label: "Total", cells: ["", "", m(j.excl), m(j.incl), ...was(j.incl, prior?.incl)] },
  });

  out.push({
    title: "People",
    head: ["Person", "Sales", "Excl. tax", "Incl. tax", ...before],
    rows: merged(j.users, prior?.users, (label) => ({ label, n: 0, excl: 0, incl: 0 })).map((r) => ({ label: r.label, cells: [String(r.n), m(r.excl), m(r.incl), ...was(r.incl, find(prior?.users, r.label)?.incl)] })),
    total: { label: "Total", cells: ["", m(j.excl), m(j.incl), ...was(j.incl, prior?.incl)] },
  });
  return out;
}

// What Helvetica can write: printable ASCII and Latin-1, and the few others WinAnsi has.
const WIN = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
export function winAnsi(s: string): string {
  let out = "";
  for (const ch of String(s)) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN.has(ch)) out += ch;
    else if (c < 0x20) out += " ";
    else {
      const bare = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      out += bare && [...bare].every((b) => b.codePointAt(0)! <= 0xff) ? bare : "?";
    }
  }
  return out;
}

const A4: [number, number] = [595.28, 841.89];
const M = 40;
const INK = rgb(0.12, 0.14, 0.13);
const SOFT = rgb(0.42, 0.44, 0.42);
const LINE = rgb(0.9, 0.89, 0.86);
const GREEN = rgb(0.11, 0.36, 0.27);
const TINT = rgb(0.93, 0.96, 0.94);

export async function journalPdf(r: PdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(winAnsi(`Sales journal · ${r.business} · ${r.days}`));
  doc.setAuthor("EasyPay");
  doc.setCreator("EasyPay");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const right = A4[0] - M;
  let page = doc.addPage(A4);
  let y = A4[1] - M;
  const newPage = () => { page = doc.addPage(A4); y = A4[1] - M; };
  const room = (h: number) => { if (y - h < M + 24) newPage(); };
  const text = (s: string, x: number, size: number, font = regular, color = INK) => page.drawText(winAnsi(s), { x, y, size, font, color });
  const textRight = (s: string, xr: number, size: number, font = regular, color = INK) => { const t = winAnsi(s); page.drawText(t, { x: xr - font.widthOfTextAtSize(t, size), y, size, font, color }); };
  const fit = (s: string, size: number, font: typeof regular, width: number) => { let t = winAnsi(s); while (t.length > 1 && font.widthOfTextAtSize(t, size) > width) t = t.slice(0, -2) + "…"; return winAnsi(t); };
  const rule = (color = LINE) => page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.6, color });

  y -= 14; text(fit(r.business, 17, bold, right - M), M, 17, bold); y -= 15;
  y -= 6; text("SALES JOURNAL", M, 9, bold, GREEN); y -= 15;
  text(fit(r.days, 12, regular, right - M), M, 12); y -= 13;
  if (r.compared) { text(fit(`compared with ${r.compared}`, 9, regular, right - M), M, 9, regular, SOFT); y -= 12; }
  text(fit(r.basis, 8.5, regular, right - M), M, 8.5, regular, SOFT); y -= 8;

  // the figures above the tables, three side by side
  y -= 8; room(48);
  const w = (right - M - 16) / 3;
  r.tiles.forEach((t, i) => {
    const x = M + i * (w + 8);
    page.drawRectangle({ x, y: y - 40, width: w, height: 44, color: TINT });
    page.drawText(fit(t.label, 8.5, regular, w - 14), { x: x + 8, y: y - 10, size: 8.5, font: regular, color: SOFT });
    page.drawText(fit(t.value, 14, bold, w - 14), { x: x + 8, y: y - 25, size: 14, font: bold, color: GREEN });
    if (t.note) page.drawText(fit(t.note, 7.5, regular, w - 14), { x: x + 8, y: y - 36, size: 7.5, font: regular, color: SOFT });
  });
  y -= 48;

  for (const t of r.tables) {
    y -= 12; room(60);
    text(t.title.toUpperCase(), M, 8, bold, SOFT); y -= 6;
    rule(); y -= 11;
    // the first column takes what the figures leave; the figures are right-aligned in equal columns
    const n = t.head.length - 1;
    const colW = Math.min(88, (right - M - 150) / Math.max(1, n));
    const edge = (i: number) => right - (n - 1 - i) * colW; // right edge of figure column i
    const header = () => {
      text(t.head[0], M, 8, bold, SOFT);
      for (let i = 0; i < n; i++) textRight(t.head[i + 1], edge(i), 8, bold, SOFT);
      y -= 4.5; rule(); y -= 10;
    };
    header();
    const row = (x: PdfRow, strong: boolean) => {
      room(16);
      const font = strong ? bold : regular;
      text(fit(x.label, 9, font, right - M - n * colW - 6), M, 9, font);
      x.cells.forEach((c, i) => textRight(fit(c, 9, font, colW - 4), edge(i), 9, font));
      y -= 4.5; rule(); y -= 10;
    };
    if (t.rows.length === 0) { text("Nothing in these days.", M, 9, regular, SOFT); y -= 15; }
    for (const x of t.rows) row(x, false);
    if (t.total) row(t.total, true);
    for (const note of t.notes ?? []) { room(14); text(fit(note, 8.5, regular, right - M), M, 8.5, regular, SOFT); y -= 12; }
  }

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const foot = winAnsi(`EasyPay · ${r.business} · Sales journal · ${r.days} · made ${r.made}${pages.length > 1 ? ` · page ${i + 1} of ${pages.length}` : ""}`);
    p.drawText(fit(foot, 8, regular, right - M), { x: M, y: M - 14, size: 8, font: regular, color: SOFT });
  });
  return doc.save();
}
