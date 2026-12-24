// journal-params.test.mjs — the sales journal's address, read in one place for the page and the PDF (web/lib/journal-params.ts).
// Usage: node web/lib/journal-params.test.mjs   (Node runs the .ts file itself)
import assert from "node:assert/strict";
import { parseParams, toQuery, activeFilters } from "./journal-params.ts";

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log("PASS " + name);
  } catch (e) {
    failures++;
    console.log("FAIL " + name + "\n  " + (e && e.message));
  }
}

check("no dates is today; one date is that day", () => {
  assert.deepEqual(parseParams({}, "2026-12-06").range, { from: "2026-12-06", to: "2026-12-06" });
  assert.deepEqual(parseParams({ from: "2026-12-01" }, "2026-12-06").range, { from: "2026-12-01", to: "2026-12-01" });
});

check("a backwards range is swapped; a day that is not a day is today", () => {
  assert.deepEqual(parseParams({ from: "2026-12-05", to: "2026-12-01" }, "2026-12-06").range, { from: "2026-12-01", to: "2026-12-05" });
  assert.deepEqual(parseParams({ from: "2026-02-30" }, "2026-12-06").range, { from: "2026-12-06", to: "2026-12-06" });
});

check("compare must be one of the choices", () => {
  assert.equal(parseParams({ cmp: "previous-month" }, "2026-12-06").cmp, "previous-month");
  assert.equal(parseParams({ cmp: "nonsense" }, "2026-12-06").cmp, "none");
});

check("filters: the till, the person, the item and the hours", () => {
  const p = parseParams({ till: "Counter", usr: "Asha", item: "Toy", t0: "09:30", t1: "17:00" }, "2026-12-06");
  assert.deepEqual(p.filters, { device: "Counter", user: "Asha", item: "Toy", from: 570, to: 1020 });
  assert.deepEqual(parseParams({ t0: "9:30", t1: "x" }, "2026-12-06").filters, { device: undefined, user: undefined, item: undefined, from: undefined, to: undefined });
});

check("a full day is no filter; the badge counts what narrows", () => {
  assert.equal(activeFilters({ usr: "A", item: "", t0: "00:00", t1: "23:59" }), 1);
  assert.equal(activeFilters({ usr: "B", item: "C", t0: "08:00", t1: "" }), 3);
  // the till is picked at the top of the page, in plain sight
  assert.equal(activeFilters({ till: "A" }), 0);
  assert.equal(activeFilters({}), 0);
});

check("toQuery: the same link back, and the receipt is left out", () => {
  const sp = { from: "2026-12-01", to: "2026-12-05", cmp: "previous-period", till: "Counter", t0: "09:00", receipt: "abc" };
  const q = new URLSearchParams(toQuery(parseParams(sp, "2026-12-06"), sp));
  assert.equal(q.get("from"), "2026-12-01");
  assert.equal(q.get("to"), "2026-12-05");
  assert.equal(q.get("cmp"), "previous-period");
  assert.equal(q.get("till"), "Counter");
  assert.equal(q.get("t0"), "09:00");
  assert.equal(q.get("receipt"), null);
  // parsing what it wrote gives the same report
  assert.deepEqual(parseParams(Object.fromEntries(q), "2026-12-06"), parseParams(sp, "2026-12-06"));
});

console.log(failures ? `${failures} FAILED` : "JOURNAL PARAMS PASS");
process.exit(failures ? 1 : 0);
