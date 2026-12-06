// slips.test.mjs — the little papers a Movements document peek shows (web/lib/slips.ts).
// Usage: node web/lib/slips.test.mjs   (the two .ts files are compiled here: slips imports papers without an extension)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "..", "package.json"));
const ts = require("typescript");
const compile = (name, stubs = {}) => {
  const js = ts.transpileModule(readFileSync(join(here, name + ".ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function("require", "module", "exports", js)((id) => (id in stubs ? stubs[id] : require(id)), mod, mod.exports);
  return mod.exports;
};
const { invoiceSlip, movedSlip, pair, WIDTH } = compile("slips", { "./papers": compile("papers") });

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log("PASS " + name);
  } catch (e) {
    failures += 1;
    console.log("FAIL " + name + " " + e.message);
  }
}
const text = (lines) => lines.map((l) => l.t);

check("a pair is exactly as wide as the paper, the left cut when they would not fit", () => {
  assert.equal(pair("Total", "1,620.00").t.length, WIDTH);
  const long = pair("x".repeat(80), "9.00");
  assert.equal(long.t.length, WIDTH);
  assert.ok(long.t.endsWith(" 9.00") || long.t.endsWith("9.00"));
});

const inv = {
  number: "INV-0650", status: "issued", issued_on: "2026-12-05", buyer: "Walk-in customer", due: "2026-12-05",
  lines: [{ kind: "line", name: "Interior cleaner 500ml", qty: 2000, unit_price: 81000 }],
  subtotal: 162000, discount_total: 0, tax_total: 21130, total: 162000, paid: 100000,
};
check("an invoice slip names the invoice, its lines and the figures the invoice keeps", () => {
  const t = text(invoiceSlip(inv, 2));
  assert.ok(t.includes("INV-0650"));
  assert.ok(t.some((l) => l.startsWith("2 x Interior cleaner 500ml") && l.endsWith("1,620.00")));
  assert.ok(t.some((l) => l.startsWith("VAT") && l.endsWith("211.30")));
  assert.ok(t.some((l) => l.startsWith("Total") && l.endsWith("1,620.00")));
  assert.ok(t.some((l) => l.startsWith("Due") && l.endsWith("620.00")));
  for (const l of t) assert.ok(l.length <= WIDTH, l);
});
check("an invoice not yet issued says so and shows no payment", () => {
  const t = text(invoiceSlip({ ...inv, status: "draft" }, 2));
  assert.ok(t.some((l) => /Draft/.test(l)));
  assert.ok(!t.some((l) => l.startsWith("Paid")));
});
check("a transfer or a count slip lists what moved, a long name wrapped under itself", () => {
  const t = text(movedSlip("Transfer", "TR-0003", "2026-12-01", ["Shop to Warehouse"], [{ name: "3 IN 1 VACCUM CLEANER with a very long name indeed to wrap", qty: 5000 }, { name: "Card", qty: -1000 }]));
  assert.ok(t.includes("TRANSFER") && t.includes("TR-0003") && t.includes("2026-12-01"));
  assert.ok(t.some((l) => l.endsWith("+5")));
  assert.ok(t.some((l) => l.startsWith("Card") && l.endsWith("-1")));
  assert.ok(t.some((l) => l.startsWith("  ")), "the long name continues on a second line");
  for (const l of t) assert.ok(l.length <= WIDTH, l);
});
check("a slip with nothing moved says so", () => {
  assert.ok(text(movedSlip("Stock count", "SC-1", "2026-12-01", [], [])).includes("Nothing moved."));
});

process.exitCode = failures ? 1 : 0;
console.log(failures ? `${failures} FAILED` : "all passed");
