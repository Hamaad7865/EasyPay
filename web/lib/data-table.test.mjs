// data-table.test.mjs — the rules behind the back office's data table (web/lib/data-table.ts): search, sort, paging, the
// method chips' subtotals and ticking a range of rows.
// Usage: node web/lib/data-table.test.mjs   (Node runs the .ts file itself)
import assert from "node:assert/strict";
import { groupTotals, pageOf, pickedTotal, rangeIds, searchRows, sortRows, toggleSort } from "./data-table.ts";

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

const row = (id, o = {}) => ({ id, search: "", sort: {}, group: "Cash", amount: 100, ...o });
const rows = [
  row("a", { search: "05 dec asha cash s1-t1-000100", sort: { at: 5, who: "Asha", amount: 42000 }, amount: 42000 }),
  row("b", { search: "05 dec bob card s1-t1-000099", sort: { at: 4, who: "bob", amount: 98400 }, group: "Card", amount: 98400 }),
  row("c", { search: "04 dec asha cash s1-t1-000098", sort: { at: 3, who: "Asha", amount: 276000 }, amount: 276000 }),
  row("d", { search: "04 dec cash in change float", sort: { at: 2, who: null, amount: 5000 }, amount: 5000 }),
];

check("search: every word must be in the row, in any order, ignoring case", () => {
  assert.deepEqual(searchRows(rows, "").map((r) => r.id), ["a", "b", "c", "d"]);
  assert.deepEqual(searchRows(rows, "ASHA cash").map((r) => r.id), ["a", "c"]);
  assert.deepEqual(searchRows(rows, "000099").map((r) => r.id), ["b"]);
  assert.deepEqual(searchRows(rows, "nothing here"), []);
  assert.deepEqual(searchRows(rows, "  05  ").map((r) => r.id), ["a", "b"]);
});

check("sort: numbers by value, text without regard to case, empty last, both ways, stable", () => {
  assert.deepEqual(sortRows(rows, "amount", "desc").map((r) => r.id), ["c", "b", "a", "d"]);
  assert.deepEqual(sortRows(rows, "amount", "asc").map((r) => r.id), ["d", "a", "b", "c"]);
  assert.deepEqual(sortRows(rows, "who", "asc").map((r) => r.id), ["a", "c", "b", "d"]); // Asha, Asha (kept in order), bob, nobody last
  assert.deepEqual(sortRows(rows, "who", "desc").map((r) => r.id), ["b", "a", "c", "d"]); // empty stays last whichever way
  assert.deepEqual(sortRows(rows, null, "asc").map((r) => r.id), ["a", "b", "c", "d"]); // no sort: as given
  assert.deepEqual(rows.map((r) => r.id), ["a", "b", "c", "d"]); // the list given is not changed
});

check("toggleSort: first press one way, again the other, a third takes it off", () => {
  assert.deepEqual(toggleSort({ key: null, dir: "asc" }, "who", "asc"), { key: "who", dir: "asc" });
  assert.deepEqual(toggleSort({ key: "who", dir: "asc" }, "who", "asc"), { key: "who", dir: "desc" });
  assert.deepEqual(toggleSort({ key: "who", dir: "desc" }, "who", "asc"), { key: null, dir: "asc" });
  assert.deepEqual(toggleSort({ key: "who", dir: "desc" }, "at", "desc"), { key: "at", dir: "desc" }); // a new column starts where it asks
});

check("pageOf: pages, clamped, and the rows shown", () => {
  assert.deepEqual(pageOf(0, 1, 25), { page: 1, pages: 1, from: 0, to: 0 });
  assert.deepEqual(pageOf(60, 2, 25), { page: 2, pages: 3, from: 25, to: 50 });
  assert.deepEqual(pageOf(60, 9, 25), { page: 3, pages: 3, from: 50, to: 60 });
  assert.deepEqual(pageOf(60, -4, 25), { page: 1, pages: 3, from: 0, to: 25 });
  assert.deepEqual(pageOf(25, 1, 25), { page: 1, pages: 1, from: 0, to: 25 });
});

check("groupTotals: each way of paying with its count and sum, the biggest first", () => {
  assert.deepEqual(groupTotals(rows), [
    { group: "Cash", n: 3, cents: 323000 },
    { group: "Card", n: 1, cents: 98400 },
  ]);
  assert.deepEqual(groupTotals([]), []);
});

check("rangeIds: shift-click ticks everything between two rows, either way round", () => {
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(rangeIds(ids, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(rangeIds(ids, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(rangeIds(ids, "c", "c"), ["c"]);
  assert.deepEqual(rangeIds(ids, "zz", "c"), ["c"]); // a row that is not shown (filtered out): just this one
});

check("pickedTotal: how many ticked and what they come to, only rows that exist", () => {
  assert.deepEqual(pickedTotal(rows, new Set(["a", "c", "gone"])), { n: 2, cents: 318000 });
  assert.deepEqual(pickedTotal(rows, new Set()), { n: 0, cents: 0 });
});

console.log(failures ? `${failures} FAILED` : "DATA TABLE PASS");
process.exit(failures ? 1 : 0);
