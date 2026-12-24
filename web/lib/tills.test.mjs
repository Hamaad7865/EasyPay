// tills.test.mjs: which tills a report offers, and which one an address asks for (lib/tills.ts).
// Usage: node web/lib/tills.test.mjs
import assert from "node:assert/strict";
import { tillName, tillOf, tillsAt, withTill } from "./tills.ts";

const till = (id, store_id, o = {}) => ({ id, name: "Counter", code: "T1", store_id, gone: false, ...o });
const all = [till("a", "main"), till("b", "main", { name: "Back" }), till("c", "quay"), till("d", "quay", { code: "T2", gone: true })];

assert.deepEqual(tillsAt(all, null).map((t) => t.id), ["a", "b", "c", "d"]);
assert.deepEqual(tillsAt(all, "quay").map((t) => t.id), ["c", "d"]);

assert.equal(tillOf({}, all, null), null);
assert.equal(tillOf({ till: "" }, all, null), null);
assert.equal(tillOf({ till: "b" }, all, null), "b");
assert.equal(tillOf({ till: ["b", "c"] }, all, null), "b");
assert.equal(tillOf({ till: "b" }, all, "main"), "b");
// a till of a branch that is not the one picked, and one that is nobody's
assert.equal(tillOf({ till: "b" }, all, "quay"), null);
assert.equal(tillOf({ till: "zz" }, all, null), null);

// the same name in two branches is no matter; twice in one branch, the code tells them apart
assert.equal(tillName(all[0], all), "Counter");
assert.equal(tillName(all[2], all), "Counter T1");
assert.equal(tillName(all[3], all), "Counter T2 (removed)");

assert.equal(withTill(null), "");
assert.equal(withTill("b"), "&till=b");
console.log("tills: all passed");
