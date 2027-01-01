// nav.test.mjs — the back office's menu: which pages a restaurant and a shop
// have, and which line is lit for an address (web/app/backoffice/nav.ts).
// Usage: node web/lib/nav.test.mjs   (Node runs the .ts file itself)
import assert from "node:assert/strict";
import { GROUPS, groupOf, groupsFor, isOn, pagesOf } from "../app/backoffice/nav.ts";

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log("PASS " + name);
  } catch (e) {
    failures += 1;
    console.log("FAIL " + name + " " + (e && e.message ? e.message.split("\n")[0] : e));
  }
}
const hrefs = (mode) => groupsFor(mode).flatMap((g) => g.links.map((l) => l.href));
const lit = (mode, path) => groupsFor(mode).flatMap((g) => g.links).filter((l) => isOn(l.href, path)).map((l) => l.label);

check("a shop has Import products and Barcode labels in its Catalog, after Products; a restaurant has neither", () => {
  const catalog = groupsFor("retail").find((g) => g.links.some((l) => l.href === "/backoffice/items"));
  const labels = catalog.links.map((l) => l.label);
  assert.equal(catalog.title, "Catalog");
  assert.deepEqual(labels.slice(labels.indexOf("Products"), labels.indexOf("Products") + 3), ["Products", "Import products", "Barcode labels"]);
  assert.ok(!hrefs("restaurant").includes("/backoffice/items/labels"));
  assert.ok(!hrefs("restaurant").includes("/backoffice/items/import"));
});
check("a shop has Gift receipts, after Credit notes; a restaurant has not", () => {
  const all = hrefs("retail");
  assert.equal(all.indexOf("/backoffice/gift-receipts"), all.indexOf("/backoffice/credit-notes") + 1);
  assert.ok(!hrefs("restaurant").includes("/backoffice/gift-receipts"));
});
check("on Barcode labels only Barcode labels is lit, not Products above it", () => {
  assert.deepEqual(lit("retail", "/backoffice/items/labels"), ["Barcode labels"]);
});
check("on the products list and on a product's own page, Products is lit; on the import, Import products", () => {
  assert.deepEqual(lit("retail", "/backoffice/items"), ["Products"]);
  assert.deepEqual(lit("retail", "/backoffice/items/0b0e6f0e-1111-4222-8333-444455556666"), ["Products"]);
  assert.deepEqual(lit("retail", "/backoffice/items/import"), ["Import products"]);
});
check("a page under another keeps its parent lit when it has no line of its own", () => {
  assert.deepEqual(lit("retail", "/backoffice/purchase-orders/receive"), ["Purchase orders"]);
  assert.deepEqual(lit("retail", "/backoffice/stock-counts/abc"), ["Counts"]);
  assert.deepEqual(lit("restaurant", "/backoffice/tables/plan"), ["Floor plan"]);
});
check("pages whose addresses begin alike do not light each other", () => {
  assert.deepEqual(lit("retail", "/backoffice/stock"), ["Stock on hand"]);
  assert.deepEqual(lit("retail", "/backoffice/stock-movements"), ["Movements"]);
  assert.deepEqual(lit("retail", "/backoffice/reports/stock"), ["Stock reports"]);
});
check("the dashboard is lit on the dashboard alone", () => {
  assert.ok(isOn("/backoffice", "/backoffice"));
  assert.ok(!isOn("/backoffice", "/backoffice/items"));
});
check("every address in the menu lights exactly one line for the business that has it", () => {
  for (const mode of ["restaurant", "retail"]) {
    for (const href of hrefs(mode)) assert.equal(lit(mode, href).length, 1, mode + " " + href + ": " + lit(mode, href).join());
  }
});
check("the group that opens for Barcode labels is the catalog's, and the search lists the page for a shop only", () => {
  const catalog = GROUPS.find((g) => g.links.some((l) => l.href === "/backoffice/items")).id;
  assert.equal(groupOf("/backoffice/items/labels", "retail"), catalog);
  assert.ok(pagesOf("retail").some((p) => p.label === "Barcode labels"));
  assert.ok(pagesOf("retail").some((p) => p.label === "Import products"));
  assert.ok(!pagesOf("restaurant").some((p) => p.label === "Barcode labels" || p.label === "Import products"));
});

check("the MRA page is in the menu for a client on MRA only", () => {
  const has = (mra) => groupsFor("restaurant", true, mra).some((g) => g.links.some((l) => l.href === "/backoffice/mra"));
  assert.equal(has(true), true);
  assert.equal(has(false), false);
  assert.equal(groupsFor("retail", true, true).some((g) => g.links.some((l) => l.href === "/backoffice/mra")), true);
  assert.ok(pagesOf("retail", true, true).some((p) => p.label === "MRA e-invoicing"));
  assert.ok(!pagesOf("retail", true).some((p) => p.label === "MRA e-invoicing"));
  assert.equal(groupOf("/backoffice/mra", "restaurant", true, true), "finance");
});

check("Transfers is under Stock for an account with two or more branches only, a restaurant's and a shop's", () => {
  for (const mode of ["restaurant", "retail"]) {
    const has = (many) => groupsFor(mode, true, false, many).some((g) => g.links.some((l) => l.href === "/backoffice/transfers"));
    assert.equal(has(true), true);
    assert.equal(has(false), false);
    assert.equal(groupOf("/backoffice/transfers", mode, true, false, true), "stock");
  }
});

check("Branches and Restock branches are for an account with several branches, the second a shop's", () => {
  const has = (mode, many, href) => pagesOf(mode, true, false, many).some((l) => l.href === href);
  for (const mode of ["restaurant", "retail"]) {
    assert.equal(has(mode, true, "/backoffice/branches"), true);
    assert.equal(has(mode, false, "/backoffice/branches"), false);
  }
  assert.equal(has("retail", true, "/backoffice/restock"), true);
  assert.equal(has("restaurant", true, "/backoffice/restock"), false);
});

check("a login limited to some branches is offered no page that is only about what every branch shares", () => {
  for (const mode of ["restaurant", "retail"]) {
    const all = pagesOf(mode, true, false, true).map((l) => l.href);
    const own = pagesOf(mode, true, false, true, true).map((l) => l.href);
    for (const h of ["settings", "taxes", "roles", "discounts", "categories", "company", "data", "receipt-design"]) {
      assert.ok(all.includes("/backoffice/" + h), h);
      assert.ok(!own.includes("/backoffice/" + h), h);
    }
    for (const h of ["stock", "transfers", "staff", "pos", "items", "customers", "reports/sales", "branches"]) assert.ok(own.includes("/backoffice/" + h), h);
  }
});

console.log(failures === 0 ? "NAV PASS" : `NAV FAIL (${failures})`);
process.exit(failures ? 1 : 0);
