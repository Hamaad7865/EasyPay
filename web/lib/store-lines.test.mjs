// store-lines.test.mjs: a list of stores typed or pasted in /admin (lib/store-lines.ts).
// Usage: node web/lib/store-lines.test.mjs
import assert from "node:assert/strict";
import { storeLines } from "./store-lines.ts";

const read = (t, taken = ["S1"]) => storeLines(t, taken).map((s) => [s.name, s.code, s.address, s.phone]);
const errors = (t, taken = ["S1"]) => storeLines(t, taken).map((s) => s.error);

// as it was: a name and a code, or a name alone, which is given the next free code
assert.deepEqual(read("Rose Hill, RH\nCurepipe, cpe\n\nQuatre Bornes\n"), [["Rose Hill", "RH", "", ""], ["Curepipe", "CPE", "", ""], ["Quatre Bornes", "S2", "", ""]]);
assert.deepEqual(storeLines("A\nB, X", []).map((s) => s.given), [true, false]);
// a code typed further down, or one the client has, is not given to another
assert.deepEqual(read("A\nB, S2\nC", ["S1", "S3"]).map((s) => s[1]), ["S4", "S2", "S5"]);

// with commas: the address keeps its own, and the phone is told by its digits
assert.deepEqual(read("Rose Hill, RH, Royal Road, Rose Hill, 5 123 4567"), [["Rose Hill", "RH", "Royal Road, Rose Hill", "5 123 4567"]]);
assert.deepEqual(read("Rose Hill, RH, Royal Road"), [["Rose Hill", "RH", "Royal Road", ""]]);
assert.deepEqual(read("Rose Hill, RH, +230 5123-4567"), [["Rose Hill", "RH", "", "+230 5123-4567"]]);
assert.deepEqual(read("Rose Hill, RH, Royal Road, 72201"), [["Rose Hill", "RH", "Royal Road, 72201", ""]], "a postcode is the address's");
assert.deepEqual(read("Rose Hill, , Royal Road, 4641234"), [["Rose Hill", "S2", "Royal Road", "4641234"]]);
assert.deepEqual(read("Rose Hill; RH; 12, Royal Road; 4641234"), [["Rose Hill", "RH", "12, Royal Road", "4641234"]]);

// from a spreadsheet: columns, whatever is in them, and an address on two lines comes in quotes
assert.deepEqual(read("Rose Hill\tRH\t12, Royal Road\t464 1234\r\nCurepipe\t\t\t675 1234\r\n"), [["Rose Hill", "RH", "12, Royal Road", "464 1234"], ["Curepipe", "S2", "", "675 1234"]]);
assert.deepEqual(read('Rose Hill\tRH\t"Royal Road\nRose Hill"\t464 1234\nCurepipe\tCPE'), [["Rose Hill", "RH", "Royal Road\nRose Hill", "464 1234"], ["Curepipe", "CPE", "", ""]]);
assert.deepEqual(read("Name\tCode\tAddress\tPhone\nRose Hill\tRH\tRoyal Road\t464 1234").length, 1, "the headings are not a store");
assert.deepEqual(read("Branch name, Code\nRose Hill, RH"), [["Rose Hill", "RH", "", ""]]);
assert.ok(errors("A\tB1\tc\t4641234\tmanager")[0].includes("four columns"));

// quotes: a comma in a name, and a quote that is only a quote
assert.deepEqual(read('"Arcades, Rose Hill", RH, "12, Royal Road"'), [["Arcades, Rose Hill", "RH", "12, Royal Road", ""]]);
assert.deepEqual(read('Chez "Paul", CP\n"Paul, P2\nLast, L'), [['Chez "Paul"', "CP", "", ""], ['"Paul', "P2", "", ""], ["Last", "L", "", ""]]);

// what is refused, on its line
assert.deepEqual(errors("A, X\nB, X\nC, S1").map(Boolean), [false, true, true]);
assert.ok(errors("A, X\nB, x")[1].includes("two lines"));
assert.ok(errors("C, s1")[0].includes("already used"));
assert.ok(errors("Rose Hill, Royal Road, 4641234")[0].includes("not a code"), "an address in the code's place is said, not taken");
assert.ok(errors(", RH")[0].includes("no name"));
assert.ok(errors("A, X, " + "y".repeat(241))[0].includes("240"));
assert.deepEqual(errors(Array.from({ length: 101 }, (_, i) => "Shop " + i).join("\n")).filter(Boolean).length, 1);
assert.deepEqual(read(" \n\n"), []);

console.log("PASS store-lines");
