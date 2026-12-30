// settle-split.test.mjs — how a payment is put on the bills ticked (web/lib/settle-split.ts).
// Usage: node web/lib/settle-split.test.mjs   (Node runs the .ts file itself)
import assert from "node:assert/strict";
import { invoiceMethod, readTicks, spread, tickOf } from "./settle-split.ts";

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log("PASS " + name); } catch (e) { failures++; console.log("FAIL " + name + " " + e.message); }
};
const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
check("the oldest is paid off before the next is touched, and nothing is left over", () => {
  assert.deepEqual(spread([{ owed: 500 }, { owed: 300 }, { owed: 200 }], 600).map((x) => x.take), [500, 100]);
  assert.deepEqual(spread([{ owed: 500 }, { owed: 300 }], 800).map((x) => x.take), [500, 300]);
});
check("a tick is read as it was written", () => {
  assert.deepEqual(readTicks([tickOf({ kind: "bill", id: A, owed: 6500 }), tickOf({ kind: "invoice", id: B, owed: 1 })]), [{ kind: "bill", id: A, owed: 6500 }, { kind: "invoice", id: B, owed: 1 }]);
});
check("anything else, nothing owed, or the same bill twice is refused", () => {
  for (const v of [["x"], [`bill:${A}:0`], [`bill:${A}:-5`], [`bill:${A}:1`, `bill:${A}:1`]]) assert.equal(readTicks(v), null);
});
check("an invoice is told how it was paid in its own words", () => {
  assert.deepEqual([["cash", "Cash"], ["card", "Card"], ["other", "Cheque"], ["other", "Bank transfer"], ["qr", "Juice"], ["other", "Voucher"]].map(([k, n]) => invoiceMethod(k, n)), ["cash", "card", "cheque", "bank", "mobile", "other"]);
});
if (failures) process.exit(1);
