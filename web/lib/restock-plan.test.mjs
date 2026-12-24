// restock-plan.test.mjs — which branch sends what to which (web/lib/restock-plan.ts).
// Usage: node web/lib/restock-plan.test.mjs   (the hook lets a .ts file name another without its extension, as Next does)
import assert from "node:assert/strict";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !/\\.[a-z]+$/.test(s)) return next(s + ".ts", c); throw e; } }`,
    ),
);
const { needOf, plan, spareOf } = await import("./restock-plan.ts");

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log("PASS " + name); } catch (e) { failures++; console.log("FAIL " + name + " " + e.message); }
};
const line = (store, qty, more = {}) => ({ store, key: "cola", qty: qty * 1000, reorderPoint: null, reorderQty: null, coming: 0, sold30: 0, ...more });
const at = (n) => ({ reorderPoint: n * 1000 });

check("a branch at its level needs what an order would buy it, one with no level needs nothing", () => {
  assert.equal(needOf(line("a", 2, at(5))), 3000);
  assert.equal(needOf(line("a", 5, at(5))), 1000);
  assert.equal(needOf(line("a", 2, { ...at(5), reorderQty: 12000 })), 12000);
  assert.equal(needOf(line("a", 6, at(5))), 0);
  assert.equal(needOf(line("a", 0)), 0);
});
check("what is already coming counts", () => {
  assert.equal(needOf(line("a", 2, { ...at(5), coming: 6000 })), 0);
  assert.equal(spareOf(line("a", 2, { ...at(5), coming: 60000 })), 0);
});
check("a branch spares what is above its level, or above a month's sales when it has none; whole units only", () => {
  assert.equal(spareOf(line("a", 20, at(5))), 15000);
  assert.equal(spareOf(line("a", 20, { sold30: 8000 })), 12000);
  assert.equal(spareOf(line("a", 20)), 20000);
  assert.equal(spareOf({ ...line("a", 0), qty: 2700 }), 2000);
  assert.equal(spareOf(line("a", -3)), 0);
});
check("one branch that covers it all is asked before two", () => {
  const { moves, short } = plan([line("a", 0, at(6)), line("b", 10, at(6)), line("c", 30, at(6))]);
  assert.deepEqual(moves, [{ from: "c", to: "a", key: "cola", qty: 6000 }]);
  assert.deepEqual(short, []);
});
check("the emptiest shelf is served first, and what nobody has is short", () => {
  const { moves, short } = plan([line("a", 3, at(6)), line("b", 0, at(6)), line("c", 13, at(6))]);
  assert.deepEqual(moves, [{ from: "c", to: "b", key: "cola", qty: 6000 }, { from: "c", to: "a", key: "cola", qty: 1000 }]);
  assert.deepEqual(short, [{ store: "a", key: "cola", have: 3000, qty: 2000 }]);
});
check("a second product rides with the first when both branches could send it", () => {
  const two = (key, b, c) => [{ ...line("a", 0, at(5)), key }, { ...line("b", b, at(1)), key }, { ...line("c", c, at(1)), key }];
  const { moves } = plan([...two("k1", 50, 40), ...two("k2", 30, 60)]);
  assert.deepEqual(moves.map((m) => m.from), ["b", "b"]);
});
check("nothing is sent twice, and no branch is taken below its own level", () => {
  const lines = [];
  for (let i = 0; i < 20; i++) lines.push(line("s" + String(i).padStart(2, "0"), i, at(8)));
  const { moves } = plan(lines);
  const left = new Map(lines.map((l) => [l.store, l.qty]));
  for (const m of moves) { assert.ok(m.qty > 0 && m.from !== m.to); left.set(m.from, left.get(m.from) - m.qty); }
  for (const l of lines) if (l.qty > 8000) assert.ok(left.get(l.store) >= 8000, l.store);
});

console.log(failures === 0 ? "RESTOCK PASS" : `RESTOCK FAIL (${failures})`);
process.exit(failures ? 1 : 0);
