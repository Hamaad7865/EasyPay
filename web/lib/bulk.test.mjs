// bulk.test.mjs — one supplier order for all branches: how a delivery is shared out, and the refusals (web/lib/bulk.ts).
// Usage: node web/lib/bulk.test.mjs   (the hook lets a .ts file name another without its extension, as Next does)
import assert from "node:assert/strict";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (s.startsWith(".") && !/\\.[a-z]+$/.test(s)) return next(s + ".ts", c); throw e; } }`,
    ),
);
const { bulkProblem, share, splitNow } = await import("./bulk.ts");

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
const of = (o) => new Map(Object.entries(o));
const now = (l, hub = "hub") => Object.fromEntries(splitNow({ asked: of(l.asked), sent: of(l.sent ?? {}), got: l.got, held: l.held ?? l.got }, hub));

check("enough for everyone gives everyone what they asked", () => {
  assert.deepEqual(share(9000, [5000, 3000]), [5000, 3000]);
  assert.deepEqual(share(8000, [5000, 3000]), [5000, 3000]);
});
check("less is shared in proportion, in whole pieces, and all of it is given", () => {
  assert.deepEqual(share(4000, [5000, 3000]), [3000, 1000]);
  assert.deepEqual(share(2000, [1000, 1000, 1000]), [1000, 1000, 0]);
  assert.deepEqual(share(0, [1000, 1000]), [0, 0]);
  assert.deepEqual(share(5000, []), []);
});
check("over many shares nothing is made or lost, and nobody gets more than they asked", () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let k = 0; k < 3000; k++) {
    const w = Array.from({ length: 1 + rnd(20) }, () => rnd(12) * 1000);
    const total = rnd(150) * 1000;
    const out = share(total, w);
    assert.equal(out.reduce((a, x) => a + x, 0), Math.min(total, w.reduce((a, x) => a + x, 0)));
    assert.ok(out.every((x, i) => x >= 0 && x <= w[i] && x % 1000 === 0));
  }
});
check("all of it arrived: each branch gets its own, and the one it came to keeps its own", () => {
  assert.deepEqual(now({ asked: { hub: 4000, a: 5000, b: 3000 }, got: 12000 }), { a: 5000, b: 3000 });
});
check("half of it arrived: half each", () => {
  assert.deepEqual(now({ asked: { hub: 4000, a: 4000, b: 4000 }, got: 6000 }), { a: 2000, b: 2000 });
});
check("the rest arrives later: only what is still owed goes", () => {
  assert.deepEqual(now({ asked: { hub: 4000, a: 4000, b: 4000 }, sent: { a: 2000, b: 3000 }, got: 12000, held: 7000 }), { a: 2000, b: 1000 });
});
check("never more than is on the shelf, and nothing when nothing arrived", () => {
  assert.deepEqual(now({ asked: { a: 5000, b: 5000 }, got: 10000, held: 4000 }), { a: 2000, b: 2000 });
  assert.deepEqual(now({ asked: { a: 5000 }, got: 5000, held: -2000 }), { a: 0 });
  assert.deepEqual(now({ asked: { a: 5000 }, got: 0, held: 9000 }), { a: 0 });
});
check("sent more than its share already: nothing more, and nothing below zero", () => {
  assert.deepEqual(now({ asked: { a: 5000, b: 5000 }, sent: { a: 5000 }, got: 6000, held: 1000 }), { a: 0, b: 1000 });
});
check("what is sold by weight is shared by the gram", () => {
  assert.deepEqual(now({ asked: { a: 1500, b: 1500 }, got: 1001 }), { a: 501, b: 500 });
});
check("each refusal has its sentence, and what nobody said has none", () => {
  const codes = ["forbidden", "company-only", "unknown-store", "split-changed", "not-open", "already-received", "bad-line", "not-draft", "no-lines", "unknown-supplier", "unknown-order", "unknown-line", "unknown-item", "not-counted", "pick-variant", "not-enough-stock:x:1"];
  const said = codes.map(bulkProblem);
  assert.ok(said.every(Boolean), codes.filter((c) => !bulkProblem(c)).join());
  assert.equal(new Set(said).size, said.length);
  assert.equal(bulkProblem("something else"), null);
});

process.exitCode = failures ? 1 : 0;
console.log(failures ? `${failures} FAILED` : "all passed");
