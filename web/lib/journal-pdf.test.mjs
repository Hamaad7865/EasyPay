// journal-pdf.test.mjs — the sales journal's PDF (web/lib/journal-pdf.ts): its tables say what the journal says, and the file is a PDF.
// Usage: node web/lib/journal-pdf.test.mjs   (Node runs the .ts files itself)
import assert from "node:assert/strict";
import { buildJournal } from "./journal.ts";
import { PDFDocument } from "pdf-lib";
import { journalPdf, journalTables, winAnsi } from "./journal-pdf.ts";

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log("PASS " + name);
  } catch (e) {
    failures++;
    console.log("FAIL " + name + "\n  " + (e && e.message));
  }
}

const doc = (id, o = {}) => ({ id, number: "S-" + id, type: "sale", total: 11500, tax: 1500, day: "2026-10-10", minute: 600, device: "Counter", employee: "Asha", customer: null, method: null, inPeriod: true, ...o });
const line = (d, o = {}) => ({ doc: d, name: "Toy", category: "Toys", qty: 1000, excl: 10000, tax: 1500, rate: "VAT 15%", discount: 500, rateName: "VAT", ratePct: "15%", ...o });
const cash = (d, amount) => ({ doc: d, method: "Cash", amount, by: "Asha", account: false });
const base = (o) => ({ from: "2026-10-01", to: "2026-10-31", docs: [], lines: [], money: [], without: [], customers: new Map(), ...o });
const m = (c) => "Rs " + (c / 100).toFixed(2);
const j = buildJournal(base({ docs: [doc("a"), doc("b", { total: 5750, tax: 750 })], lines: [line("a"), line("b", { excl: 5000, tax: 750, qty: 2500 })], money: [cash("a", 11500), cash("b", 5750)] }));
const prior = buildJournal(base({ docs: [doc("p")], lines: [line("p")], money: [cash("p", 11500)] }));

await check("the tables carry the journal's figures to the cent", () => {
  const t = Object.fromEntries(journalTables(j, null, m).map((x) => [x.title, x]));
  assert.deepEqual(Object.keys(t), ["Sale methods", "Taxes", "Payments", "Categories", "People"]);
  assert.equal(t["Sale methods"].total.cells[2], m(j.incl));
  assert.equal(t.Payments.total.cells[1], m(j.received));
  assert.deepEqual(t.Taxes.head, ["Label", "Rate", "Tax", "Discount", "Excl. tax", "Incl. tax"]);
  assert.deepEqual(t.Taxes.rows.map((r) => [r.label, r.cells[0], r.cells[1], r.cells[3], r.cells[4]]), [["VAT", "15%", m(j.vat), m(j.excl), m(j.incl)]]);
  assert.equal(t.Taxes.total.cells[2], m(j.taxes[0].discount));
  assert.equal(t.Categories.rows[0].cells[0], "3.50");
});

await check("with a comparison each table gains Before with the change", () => {
  const t = journalTables(j, prior, m).find((x) => x.title === "Sale methods");
  assert.equal(t.head.at(-1), "Before");
  assert.equal(t.total.cells.at(-1), `${m(prior.incl)}  ${j.incl > prior.incl ? "+" : "-"}${Math.abs(((j.incl - prior.incl) / prior.incl) * 100).toFixed(1)}%`);
});

await check("a row only the prior period had stays, at zero", () => {
  const other = buildJournal(base({ docs: [doc("q", { method: "Takeaway" })], lines: [line("q")], money: [cash("q", 11500)] }));
  const t = journalTables(j, other, m).find((x) => x.title === "Sale methods");
  assert.ok(t.rows.some((r) => r.label === "Takeaway" && r.cells[0] === "0" && r.cells[2] === m(0)));
});

await check("earlier, on account and deposits are said under Payments", () => {
  const t = journalTables(j, null, m, { taken: 5000, back: 1000 }).find((x) => x.title === "Payments");
  assert.ok(t.notes.some((n) => n.startsWith("Deposits: Rs 50.00 taken and Rs 10.00 given back")));
});

await check("winAnsi keeps Latin-1 and survives what Helvetica cannot write", () => {
  assert.equal(winAnsi("Crème brûlée"), "Crème brûlée");
  assert.equal(winAnsi("Rs 5 €"), "Rs 5 €");
  assert.equal(winAnsi("日本"), "??");
  assert.equal(winAnsi("tab\there"), "tab here");
});

await check("the file is a PDF of one A4 page, and a long report goes on to more", async () => {
  const input = { business: "Shop", days: "6 Dec 2026", basis: "Cash basis.", tiles: [{ label: "Sales", value: "2" }, { label: "Total", value: m(j.incl), note: "Average" }, { label: "Customers", value: "0" }], tables: journalTables(j, null, m), made: "2026-12-06 10:00" };
  const one = await journalPdf(input);
  assert.equal(Buffer.from(one.slice(0, 5)).toString(), "%PDF-");
  const pages = async (b) => (await PDFDocument.load(b)).getPageCount();
  assert.equal(await pages(one), 1);
  const many = { ...input, tables: [{ title: "Payments", head: ["Payment method", "Amount"], rows: Array.from({ length: 120 }, (_, i) => ({ label: "Method " + i, cells: [m(i)] })) }] };
  assert.ok((await pages(await journalPdf(many))) >= 3);
});

console.log(failures ? `${failures} FAILED` : "JOURNAL PDF PASS");
process.exit(failures ? 1 : 0);
