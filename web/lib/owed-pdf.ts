import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { winAnsi } from "./journal-pdf";

// "Who owes what" as an A4 file to print (after Carfectionist's): a block for each customer, the most owed first, with
// every bill and invoice they have not settled, and what it all comes to. Made here with pdf-lib and its Helvetica, as
// the sales journal's file is; the figures are the Accounts page's own (lib/owed.ts), already written out.

export type OwedPdf = {
  business: string;
  asAt: string;
  filter?: string; // what the page was searched for, when it was
  tiles: { label: string; value: string }[];
  customers: { name: string; phone: string | null; says: string; late: boolean; balance: string; docs: { ref: string; day: string; age: string; late: boolean; amount: string }[] }[];
  total: string;
  made: string;
};

const A4: [number, number] = [595.28, 841.89];
const M = 40;
const INK = rgb(0.12, 0.14, 0.13);
const SOFT = rgb(0.42, 0.44, 0.42);
const LINE = rgb(0.9, 0.89, 0.86);
const GREEN = rgb(0.11, 0.36, 0.27);
const TINT = rgb(0.93, 0.96, 0.94);
const RED = rgb(0.72, 0.16, 0.13);

export async function owedPdf(r: OwedPdf): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(winAnsi(`Who owes what · ${r.business} · ${r.asAt}`));
  doc.setAuthor("EasyPay");
  doc.setCreator("EasyPay");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const right = A4[0] - M;
  let page = doc.addPage(A4);
  let y = A4[1] - M;
  const newPage = () => { page = doc.addPage(A4); y = A4[1] - M - 10; };
  const text = (s: string, x: number, size: number, font = regular, color = INK) => page.drawText(winAnsi(s), { x, y, size, font, color });
  const textRight = (s: string, xr: number, size: number, font = regular, color = INK) => { const t = winAnsi(s); page.drawText(t, { x: xr - font.widthOfTextAtSize(t, size), y, size, font, color }); };
  const fit = (s: string, size: number, font: typeof regular, width: number) => { let t = winAnsi(s); while (t.length > 1 && font.widthOfTextAtSize(t, size) > width) t = t.slice(0, -2) + "…"; return t; };
  const rule = (color = LINE) => page.drawLine({ start: { x: M, y }, end: { x: right, y }, thickness: 0.6, color });

  y -= 14; text(fit(r.business, 17, bold, right - M), M, 17, bold); y -= 21;
  text("WHO OWES WHAT", M, 9, bold, GREEN); y -= 15;
  text(`As at ${r.asAt}`, M, 12); y -= 13;
  if (r.filter) { text(fit(`Only customers matching "${r.filter}"`, 9, regular, right - M), M, 9, regular, SOFT); y -= 12; }

  y -= 12;
  const w = (right - M - 16) / 3;
  r.tiles.forEach((t, i) => {
    const x = M + i * (w + 8);
    page.drawRectangle({ x, y: y - 30, width: w, height: 38, color: TINT });
    page.drawText(fit(t.label, 8.5, regular, w - 14), { x: x + 8, y: y - 5, size: 8.5, font: regular, color: SOFT });
    page.drawText(fit(t.value, 14, bold, w - 14), { x: x + 8, y: y - 22, size: 14, font: bold, color: GREEN });
  });
  y -= 52;

  const DAY = M + 200;
  const AGE = M + 300;
  if (r.customers.length === 0) { text("Nobody owes the shop.", M, 10, regular, SOFT); y -= 16; }
  for (const c of r.customers) {
    const head = (more: boolean) => {
      text(fit(c.name + (more ? " (continued)" : ""), 11, bold, right - M - 120), M, 11, bold);
      textRight(c.balance, right, 11, bold);
      y -= 12;
      text(fit([c.phone, c.says].filter(Boolean).join(" · "), 8.5, regular, right - M), M, 8.5, regular, c.late ? RED : SOFT);
      y -= 6; rule(); y -= 11;
    };
    // a name is never left alone at the foot of a page
    if (y - 60 < M + 24) newPage();
    head(false);
    for (const x of c.docs) {
      if (y - 14 < M + 24) { newPage(); head(true); }
      text(fit(x.ref, 9, regular, DAY - M - 18), M + 10, 9);
      text(x.day, DAY, 9);
      text(x.age, AGE, 9, regular, x.late ? RED : SOFT);
      textRight(x.amount, right, 9);
      y -= 13;
    }
    y -= 12;
  }
  if (y - 24 < M + 24) newPage();
  rule(INK); y -= 15;
  text("Owed in all", M, 11, bold); textRight(r.total, right, 11, bold);

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const foot = `EasyPay · ${r.business} · Who owes what · made ${r.made}${pages.length > 1 ? ` · page ${i + 1} of ${pages.length}` : ""}`;
    p.drawText(fit(foot, 8, regular, right - M), { x: M, y: M - 14, size: 8, font: regular, color: SOFT });
  });
  return doc.save();
}
