import Link from "next/link";
import { notFound } from "next/navigation";
import { isLimited, onlyFor, type TenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import type { PoolClient } from "pg";
import { act, on, Refused, text, UUID } from "@/lib/action";
import { parseRs } from "@/lib/money";
import { fmtQty } from "@/lib/report";
import { saveProductRow, saveVariantLines, setItemTax } from "@/lib/saves";
import { branches, formBranch, pickedOf, workingBranch } from "@/lib/branch";
import { Card, Flash, PageHead, type Search } from "../../ui";
import { Submit } from "../../busy";
import { PriceFields, type TaxChoice } from "./price-fields";
import { PicturePicker } from "./picture-picker";
import { LinesTools } from "./lines-tools";
import { CATEGORY_PICK } from "@/lib/categories";

// A shop's product, on a page of its own: what it is, what it costs and sells
// for, who supplies it and when to reorder it, and its variants (sizes,
// colours) with a barcode, a SKU, a price and a cost each. A restaurant's
// item is edited in a panel over the list and never comes here.
//
// The rules that protect the catalog are the database's (migration 0070): a
// barcode and a SKU belong to one product or variant, variants are made from
// the option values, a line with stock is not removed. This page asks, and
// says in words what the database answered.

const PATH = "/backoffice/items";

const WHY: Record<string, string> = {
  "barcode-taken": "Another product or variant already has that barcode.",
  "sku-taken": "Another product or variant already has that SKU.",
  "has-stock": "There is still stock. Bring it to zero under Stock first.",
  "bad-options": "Give each option a name and at least one value, with nothing repeated. A product that has variants keeps the number of options it has.",
  "too-many-variants": "That would make more than 1000 lines for one product.",
  "unknown-variant": "That line is no longer there. Reload the page.",
  "unknown-item": "That product is no longer there.",
  "unknown-value": "No line has that value any more. Reload the page.",
  "variant-exists": "That variant is already there.",
  "stock-not-counted": "This product counts no stock: leave the quantity empty.",
  "bad-number": "A price, a cost or a quantity is below zero.",
  "bad-picture": "That picture could not be used. Try another.",
  "unknown-picture": "That picture is no longer there. Reload the page.",
};
// runs a change; a rule the database refuses it for becomes a sentence
async function ruled<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const why = e instanceof Error ? WHY[e.message] : undefined;
    if (why) throw new Refused(why);
    throw e;
  }
}

// a quantity typed in units, kept in thousandths; empty is "none set"
function units(f: FormData, k: string): number | null {
  const raw = String(f.get(k) ?? "").trim().replace(",", ".");
  if (raw === "") return null;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0 || v > 1_000_000) throw new Refused("A reorder quantity is not a number.");
  return Math.round(v * 1000);
}
const code = (f: FormData, k: string, max: number) => text(f, k, max).replace(/\s+/g, "") || null;

async function saveProduct(f: FormData) {
  "use server";
  const given = String(f.get("id") ?? "");
  const editing = UUID.test(given);
  // a new product is given its id here, so the page to return to is known
  const id = editing ? given : crypto.randomUUID();
  await act(
    "items.edit",
    `${PATH}/${id}`,
    async (c, ctx) => {
      const name = text(f, "name", 80);
      const price = parseRs(String(f.get("price") ?? ""));
      const costText = String(f.get("cost") ?? "").trim();
      const cost = costText === "" ? null : parseRs(costText);
      const tax = String(f.get("tax") ?? "");
      const category = String(f.get("category") ?? "");
      const supplier = String(f.get("supplier") ?? "");
      // How it is sold (0131): one price each, a price for a kilo, or its price
      // typed at the till each time (0083), which is sold each and counts no stock.
      // A form that does not say leaves its unit as it was.
      const sold = String(f.get("sold") ?? "");
      const open = sold === "open";
      const unit = sold === "weight" ? "weight" : sold === "each" || open ? "each" : null;
      const counted = on(f, "track_stock") && !open;
      if (!name) throw new Refused("Give the product a name.");
      if (!open && price === null) throw new Refused("The selling price is not a number.");
      if (editing) {
        const kind = await c.query(
          `select i.sold_by, item_holds_stock(i.tenant_id, i.id) as holds,
                  (select count(*)::int from item_variants v where v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null) as lines
             from items i where i.tenant_id = $1 and i.id = $2`, [ctx.tenantId, id]);
        const was = kind.rows[0] as { sold_by: string; holds: boolean; lines: number } | undefined;
        if (open && was && was.lines > 0) throw new Refused("A product with variants keeps its prices: each variant has its own. A price typed at the till is for a product with none.");
        // a kilo is not a piece: what it holds would change meaning
        if (was && unit !== null && unit !== was.sold_by && counted && was.holds) {
          throw new Refused("It holds stock, so it cannot change between each and by the kilo. Count it to zero under Stock first, or untick Counted in stock.");
        }
      }
      if (costText !== "" && cost === null) throw new Refused("The cost is not a number.");
      if (!UUID.test(tax)) throw new Refused("Pick the tax this product carries.");
      const reorder = units(f, "reorder");
      const orderQty = units(f, "order_qty");
      // a cost is only written for someone who may see cost: their form has no cost field
      const mayCost = (await c.query(`select has_perm($1, 'costs.view') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
      const product = {
        tenantId: ctx.tenantId, id, name, price: open ? 0 : price!, cost,
        category: UUID.test(category) ? category : null,
        brand: text(f, "brand", 60) || null,
        supplier: UUID.test(supplier) ? supplier : null,
        supplierCode: text(f, "supplier_code", 60) || null,
        available: on(f, "available"), counted,
      };
      await ruled(async () => {
        if (!(await saveProductRow(c, editing, product, mayCost))) throw new Refused("That product is no longer there.");
        await c.query(`update items set open_price = $3, sold_by = coalesce($4, sold_by) where tenant_id = $1 and id = $2`, [ctx.tenantId, id, open, unit]);
        // a simple product carries its own codes; one with variants has them on its lines
        if (f.has("sku") || f.has("barcode")) {
          await c.query(`update items set sku = $3, barcode = $4 where tenant_id = $1 and id = $2`, [ctx.tenantId, id, text(f, "sku", 60) || null, code(f, "barcode", 64)]);
        }
      });
      if (!(await setItemTax(c, ctx.tenantId, id, tax))) throw new Refused("That tax is no longer there. Pick the tax this product carries.");
      // the reorder level is a branch's (multi-branch): the one pair of boxes with one branch, a pair per branch with several
      const all = await branches(c, ctx.tenantId);
      if (all.length === 1) await c.query(`select stock_set_reorder($1, $2, $3, $4, $5)`, [ctx.tenantId, all[0].id, id, reorder, orderQty]);
      else {
        for (const b of all) {
          if (!f.has("reorder_" + b.id)) continue;
          await c.query(`select stock_set_reorder($1, $2, $3, $4, $5)`, [ctx.tenantId, b.id, id, units(f, "reorder_" + b.id), units(f, "order_qty_" + b.id)]);
        }
      }
      return `${name} saved.`;
    },
    `${PATH}/${editing ? id : "new"}`,
  );
}

// Option values are added to: every combination the product does not have yet
// becomes a line. Adding a colour next season makes only that colour's lines.
async function addOptions(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("Save the product first.");
    const names: string[] = [];
    const values: string[][] = [];
    for (const n of [1, 2, 3]) {
      const name = text(f, `opt${n}`, 30);
      // the values it has, then the ones typed now; one typed again is not a second value
      const seen = new Set<string>();
      const vals = [...String(f.get(`has${n}`) ?? "").split("\n"), ...String(f.get(`val${n}`) ?? "").split(",")]
        .map((v) => v.trim().slice(0, 30))
        .filter((v) => v !== "" && !seen.has(v.toLowerCase()) && Boolean(seen.add(v.toLowerCase())));
      if (!name && vals.length === 0) continue;
      names.push(name);
      values.push(vals);
    }
    if (names.length === 0) throw new Refused("Name an option, for example Size, and give its values.");
    const r = await ruled(() => c.query(`select variants_generate($1, $2, $3, $4::jsonb) as r`, [ctx.tenantId, id, names, JSON.stringify(values)]));
    const { created, existing } = r.rows[0].r as { created: number; existing: number };
    if (created === 0) return "Every line is already there.";
    // a shop that has its barcodes made automatically: the new lines get theirs now (migration 0080; nothing otherwise)
    const coded = (await c.query(`select barcodes_auto($1, $2) as n`, [ctx.tenantId, id])).rows[0].n as number;
    return `${created} ${created === 1 ? "line" : "lines"} made${existing ? `, ${existing} already there` : ""}. ${
      coded > 0 ? "Each has a barcode of yours: type the maker's own over it if the goods carry one." : "Give them barcodes below, or type the makers' own."
    }`;
  });
}

// A picture (migration 0143), made small in the browser: the product's own,
// one for every line of a colour (option and value), or one line's own.
// remove takes it off; the picture itself stays, unnamed.
async function setPicture(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("Save the product first.");
    let picture: string | null = null;
    if (!f.get("remove")) {
      const file = f.get("jpeg");
      if (!(file instanceof Blob) || file.size === 0) throw new Refused("Choose a picture.");
      if (file.size > 400_000) throw new Refused("That picture is too large.");
      const bytes = Buffer.from(new Uint8Array(await file.arrayBuffer()));
      const r = await ruled(() => c.query(`select picture_put($1, $2, $3, $4) as id`, [ctx.tenantId, bytes, Number(f.get("width")), Number(f.get("height"))]));
      picture = r.rows[0].id as string;
    }
    const variant = String(f.get("variant") ?? "");
    const option = Number(f.get("option") ?? 0);
    const value = String(f.get("value") ?? "");
    if (UUID.test(variant)) {
      await ruled(() => c.query(`select variant_picture_set($1, $2, $3)`, [ctx.tenantId, variant, picture]));
      return picture ? "Picture put on the line." : "Picture taken off the line.";
    }
    if (option > 0 && value) {
      const r = await ruled(() => c.query(`select variant_pictures_set($1, $2, $3, $4, $5) as n`, [ctx.tenantId, id, option, value, picture]));
      const n = r.rows[0].n as number;
      return `${value}: ${picture ? "picture put on" : "picture taken off"} ${n} ${n === 1 ? "line" : "lines"}.`;
    }
    await ruled(() => c.query(`select item_picture_set($1, $2, $3)`, [ctx.tenantId, id, picture]));
    return picture ? "Picture saved." : "Picture removed.";
  });
}

// One line made for the values typed (migration 0142): a product with forty
// colours is given the one it received, not every combination it lacks.
async function addVariant(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("That product is no longer there.");
    const values = [1, 2, 3].filter((n) => f.has(`value${n}`)).map((n) => text(f, `value${n}`, 30));
    if (values.length === 0 || values.some((v) => v === "")) throw new Refused("Give every option a value.");
    const rs = (k: string) => {
      const raw = String(f.get(k) ?? "").trim();
      if (raw === "") return null;
      const cents = parseRs(raw);
      if (cents === null) throw new Refused("A price or a cost is not a number.");
      return cents;
    };
    const price = rs("price");
    const cost = rs("cost");
    const qtyText = String(f.get("qty") ?? "").trim().replace(",", ".");
    const qty = qtyText === "" ? null : Math.round(Number(qtyText) * 1000);
    if (qty !== null && (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000_000)) throw new Refused("The quantity in stock is not a number.");
    const store = qty ? await formBranch(c, ctx.tenantId, f.get("store")) : null;
    if (qty && !store) throw new Refused("Pick a branch at the top of the page before giving a quantity.");
    const mayCost = (await c.query(`select has_perm($1, 'costs.view') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
    const made = await ruled(() =>
      c.query(`select variant_add($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as id`, [
        ctx.tenantId, id, values, price, mayCost ? cost : null, text(f, "sku", 60) || null, code(f, "barcode", 64), store, qty, ctx.employeeId,
      ]),
    );
    // its name as the database wrote it, a value's spelling taken from the lines before it
    const name = (await c.query(`select name from item_variants where tenant_id = $1 and id = $2`, [ctx.tenantId, made.rows[0].id])).rows[0].name as string;
    // a shop that has its barcodes made automatically: the new line gets one now (migration 0080; nothing otherwise)
    const coded = (await c.query(`select barcodes_auto($1, $2) as n`, [ctx.tenantId, id])).rows[0].n as number;
    return `${name} added${coded > 0 ? ", with a barcode of yours" : ""}.`;
  });
}

// A value renamed on the lines that have it (migration 0141): an import that
// said Plain where the shop meant another word is put right without new lines.
// Ticked, every product with an option of that name and that value follows.
async function renameValue(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("That product is no longer there.");
    // the value picked comes as its option's number and itself: "3:Plain"
    const picked = String(f.get("from") ?? "");
    const option = Number(picked.slice(0, picked.indexOf(":")));
    const from = picked.slice(picked.indexOf(":") + 1);
    const to = text(f, "to", 30);
    if (![1, 2, 3].includes(option) || from === "") throw new Refused("Pick the value to rename.");
    if (to === "") throw new Refused("Type its new name.");
    let r;
    try {
      r = await ruled(() => c.query(`select variant_value_rename($1, $2, $3, $4, $5, $6) as r`, [ctx.tenantId, id, option, from, to, on(f, "everywhere")]));
    } catch (e) {
      if (e instanceof Error && e.message === "value-taken") {
        const where = (e as { detail?: string }).detail ?? "A product";
        throw new Refused(`${where} already has a line with ${to} beside the one that would be renamed. Remove one of the two first, or pick another name.`);
      }
      throw e;
    }
    const { lines, products } = r.rows[0].r as { lines: number; products: number };
    return `${from} is now ${to} on ${lines} ${lines === 1 ? "line" : "lines"}${products > 1 ? ` of ${products} products` : ""}.`;
  });
}

// The lines of a product as typed, saved together in one statement: by Save
// the lines, and first by the Save bar's other buttons, so a price filled in
// and not yet saved is not lost. Returns how many; none from a form without them.
async function saveTyped(c: PoolClient, ctx: TenantContext, id: string, f: FormData): Promise<number> {
  const lines = f.getAll("v").map(String).filter((v) => UUID.test(v)).map((v) => {
    const price = parseRs(String(f.get(`price:${v}`) ?? ""));
    const costText = String(f.get(`cost:${v}`) ?? "").trim();
    const cost = costText === "" ? null : parseRs(costText);
    if (price === null || (costText !== "" && cost === null)) throw new Refused("A price or a cost on one of the lines is not a number.");
    return { id: v, barcode: code(f, `barcode:${v}`, 64), sku: text(f, `sku:${v}`, 60) || null, price, cost };
  });
  if (lines.length === 0) return 0;
  const mayCost = (await c.query(`select has_perm($1, 'costs.view') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
  await ruled(() => saveVariantLines(c, ctx.tenantId, id, lines, mayCost));
  return lines.length;
}

async function saveLines(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("That product is no longer there.");
    const n = await saveTyped(c, ctx, id, f);
    return n === 1 ? "1 line saved." : `${n} lines saved.`;
  });
}

// The line to remove is bound to the button, not sent as its name and value: a
// button whose formAction is a server function has its name taken over by React.
async function removeLine(line: string, f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(line)) throw new Refused("That line is no longer there. Reload the page.");
    await ruled(() => c.query(`select variant_archive($1, $2)`, [ctx.tenantId, line]));
    return "Line removed. Receipts that sold it keep its name.";
  });
}

async function makeBarcodes(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("Save the product first.");
    await saveTyped(c, ctx, id, f);
    const r = await ruled(() => c.query(`select assign_barcodes($1, $2) as n`, [ctx.tenantId, id]));
    const n = r.rows[0].n as number;
    return n === 0 ? "Every line already has a barcode." : `${n} ${n === 1 ? "barcode" : "barcodes"} made. Print them as labels to stick on the goods.`;
  });
}

// SKUs for the lines that have none, or the product when it has no lines,
// made from its name and their values (assign_skus, migration 0150): LSP-10Y.
// One typed by hand is kept.
async function makeSkus(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("items.edit", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw new Refused("Save the product first.");
    await saveTyped(c, ctx, id, f);
    const r = (await ruled(() => c.query(`select made, first from sku_fill($1, $2)`, [ctx.tenantId, id]))).rows[0] as { made: number; first: string | null };
    if (r.made === 0) return "Every line already has a SKU.";
    return r.made === 1 ? `SKU ${r.first} made.` : `${r.made} SKUs made, like ${r.first}.`;
  });
}

async function removeProduct(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act(
    "items.edit",
    PATH,
    async (c, ctx) => {
      if (!UUID.test(id)) throw new Refused("That product is no longer there.");
      const held = await c.query(`select 1 from stock_levels where tenant_id = $1 and item_id = $2 and qty <> 0 limit 1`, [ctx.tenantId, id]);
      if (held.rowCount) throw new Refused("This product still has stock. Bring it to zero under Stock first, then remove it.");
      await c.query(`update items set deleted_at = now() where tenant_id = $1 and id = $2 and deleted_at is null`, [ctx.tenantId, id]);
      return "Product removed. Receipts that sold it keep its name.";
    },
    `${PATH}/${id}`,
  );
}

type ItemRow = {
  id: string; name: string; price: string; cost: string | null; category_id: string | null; brand: string | null;
  supplier_id: string | null; supplier_code: string | null; sku: string | null; barcode: string | null;
  is_available: boolean; open_price: boolean; track_stock: boolean; option_names: string[]; stock_qty: number; tax_id: string | null; sold_by: string;
  picture_id: string | null;
  reorder_point: number | null; reorder_qty: number | null;
};
type VariantRow = { id: string; name: string; barcode: string | null; sku: string | null; price: string; cost: string | null; option_values: string[]; qty: number; picture_id: string | null };

// The lines in the order a person looks for them (the owner, 2026-10-29): an option whose values all start
// with a number goes by the number (1, 2 … 15 Year, not 1, 10, 11 … 2); words keep the order they came in
// (S, M, L). The first option decides, then the second, then the third.
const natural = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
function inOrder(ls: VariantRow[]): VariantRow[] {
  const n = Math.max(0, ...ls.map((l) => l.option_values.length));
  const rank = Array.from({ length: n }, (_, i) => {
    const seen = [...new Set(ls.map((l) => l.option_values[i] ?? ""))];
    if (seen.every((v) => /^\d/.test(v))) seen.sort((a, b) => natural.compare(a, b));
    return new Map(seen.map((v, k) => [v, k]));
  });
  const at = (l: VariantRow, i: number) => rank[i].get(l.option_values[i] ?? "") ?? 0;
  return [...ls].sort((a, b) => {
    for (let i = 0; i < n; i++) if (at(a, i) !== at(b, i)) return at(a, i) - at(b, i);
    return 0;
  });
}
// above this many lines, a chip for each value shows only its lines
const CHIPS_FROM = 10;

const pictureSrc = (id: string | null) => (id ? `/backoffice/pictures/${id}` : null);
const rupees = (cents: string | number | null) => (cents === null ? "" : (Number(cents) / 100).toString());
const qtyUnits = (q: number | null) => (q === null ? "" : (q / 1000).toString());

export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await onlyFor("retail");
  const isNew = id === "new";
  if (!isNew && !UUID.test(id)) notFound();
  const d = await readTenant(ctx, async (c) => {
    const all = await branches(c, ctx.tenantId);
    // each branch's stock of it and its reorder level there (multi-branch)
    const levels = isNew
      ? []
      : ((
          await c.query(
            `select l.store_id, coalesce(sum(l.qty), 0)::int as qty, max(l.reorder_point) as reorder_point, max(l.reorder_qty) as reorder_qty
               from stock_levels l where l.tenant_id = $1 and l.item_id = $2 group by l.store_id`,
            [ctx.tenantId, id],
          )
        ).rows as { store_id: string; qty: number; reorder_point: number | null; reorder_qty: number | null }[]);
    const [item, variants, cats, taxes, suppliers, may] = await Promise.all([
      isNew
        ? Promise.resolve({ rows: [] as ItemRow[] })
        : c.query(
            `select i.id, i.name, i.price, i.cost, i.category_id, i.brand, i.supplier_id, i.supplier_code, i.sku, i.barcode,
                    i.is_available, i.open_price, i.track_stock, i.option_names, stock_seen(i.tenant_id, i.id, i.stock_qty)::int as stock_qty, i.sold_by, i.picture_id,
                    (select it.tax_id from item_taxes it where it.tenant_id = i.tenant_id and it.item_id = i.id and it.deleted_at is null limit 1) as tax_id,
                    (select l.reorder_point from stock_levels l where l.tenant_id = i.tenant_id and l.item_id = i.id and l.reorder_point is not null limit 1) as reorder_point,
                    (select l.reorder_qty from stock_levels l where l.tenant_id = i.tenant_id and l.item_id = i.id and l.reorder_qty is not null limit 1) as reorder_qty
               from items i where i.tenant_id = $1 and i.id = $2 and i.deleted_at is null`,
            [ctx.tenantId, id],
          ),
      isNew
        ? Promise.resolve({ rows: [] as VariantRow[] })
        : c.query(
            `select v.id, v.name, v.barcode, v.sku, v.price, v.cost, v.option_values, v.picture_id,
                    coalesce((select sum(l.qty) from stock_levels l where l.tenant_id = v.tenant_id and l.variant_id = v.id), 0)::int as qty
               from item_variants v
              where v.tenant_id = $1 and v.item_id = $2 and v.deleted_at is null
              order by v.created_at, v.name`,
            [ctx.tenantId, id],
          ),
      c.query(CATEGORY_PICK, [ctx.tenantId]),
      c.query(`select id, name, rate_bp, type, is_default from taxes where tenant_id = $1 and deleted_at is null order by is_default desc, name`, [ctx.tenantId]),
      c.query(`select id, name from suppliers where tenant_id = $1 and deleted_at is null order by lower(name)`, [ctx.tenantId]),
      c.query(`select has_perm($1, 'costs.view') as costs`, [ctx.employeeId]),
    ]);
    return {
      all,
      levels,
      item: (item.rows[0] as ItemRow | undefined) ?? null,
      variants: variants.rows as VariantRow[],
      cats: cats.rows as { id: string; name: string }[],
      taxes: taxes.rows as (TaxChoice & { is_default: boolean })[],
      suppliers: suppliers.rows as { id: string; name: string }[],
      // cost is drawn, and sent to the browser, only for someone who may see it
      mayCost: may.rows[0].costs as boolean,
    };
  });
  if (!isNew && !d.item) notFound();
  const item = d.item;
  const lines = inOrder(d.variants);
  const hasLines = lines.length > 0;
  const onHand = hasLines ? lines.reduce((a, v) => a + v.qty, 0) : (item?.stock_qty ?? 0);
  const many = d.all.length > 1;
  const at = (store: string) => d.levels.find((l) => l.store_id === store);
  // each option with the values its lines already use, in the order they first appear
  const options = [0, 1, 2].map((n) => ({
    name: item?.option_names[n] ?? "",
    values: [...new Set(lines.map((v) => v.option_values[n]).filter((v): v is string => Boolean(v)))],
  }));
  const optionRows = hasLines ? options.filter((o) => o.name !== "") : options;
  const tax = item?.tax_id ?? d.taxes[0]?.id ?? "";
  const missingCodes = hasLines ? lines.filter((v) => !v.barcode).length : item && !item.barcode ? 1 : 0;
  const missingSkus = hasLines ? lines.filter((v) => !v.sku).length : item && !item.sku ? 1 : 0;
  // the first option's values (the colours), case aside, each with the picture its lines carry
  const byFirst: { value: string; picture: string | null }[] = [];
  for (const v of lines) {
    const value = v.option_values[0];
    if (!value) continue;
    const g = byFirst.find((x) => x.value.toLowerCase() === value.toLowerCase());
    if (!g) byFirst.push({ value, picture: v.picture_id });
    else if (!g.picture) g.picture = v.picture_id;
  }
  // the branch a new line's stock goes to: the one picked, or the account's only one
  const working = workingBranch(d.all, await pickedOf(d.all));
  // options named and values given, then every combination the product lacks: a new product's
  // first lines, and folded under Add a variant once it has some
  const combinations = item && (
    <form action={addOptions}>
      <input type="hidden" name="id" value={item.id} />
      {optionRows.map((o, i) => {
        const n = (hasLines ? options.indexOf(o) : i) + 1;
        return (
          <div key={n} className="form-row" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)" }}>
            <label className="field">
              Option {n}
              <input name={`opt${n}`} defaultValue={o.name} maxLength={30} placeholder={["Size", "Colour", "Material"][n - 1]} />
            </label>
            <label className="field">
              {o.values.length > 0 ? "Add values" : "Values, separated by commas"}
              <input name={`val${n}`} maxLength={300} placeholder={o.values.length > 0 ? "A new one, or several with commas" : ["S, M, L, XL", "White, Navy", "Cotton, Linen"][n - 1]} autoComplete="off" />
              <input type="hidden" name={`has${n}`} value={o.values.join("\n")} />
              {o.values.length > 0 && (
                <span className="help has">
                  <span>Has:</span>
                  <span className="has-list">
                    {o.values.map((v) => (
                      <span key={v} className="badge">{v}</span>
                    ))}
                  </span>
                </span>
              )}
            </label>
          </div>
        );
      })}
      <Submit className="btn-sm">{hasLines ? "Make the missing lines" : "Make the lines"}</Submit>
    </form>
  );

  return (
    <div>
      <PageHead
        title={item ? item.name : "New product"}
        lede={
          item
            ? `${hasLines ? `${lines.length} ${lines.length === 1 ? "variant" : "variants"}, ` : ""}${fmtQty(onHand)} on hand${many && d.all.length <= 6 ? `: ${d.all.map((b) => `${b.name} ${fmtQty(at(b.id)?.qty ?? 0)}`).join(", ")}` : ""}.`
            : "What it is, what it costs and sells for, and who supplies it. Sizes and colours are added once it is saved."
        }
      >
        <Link href={PATH} className="btn btn-quiet">Back to products</Link>
        {item && <Link href={`${PATH}/labels?product=${item.id}`} className="btn btn-quiet">Print labels</Link>}
        {!isLimited(ctx) && <Submit form="product">{item ? "Save" : "Save product"}</Submit>}
      </PageHead>
      <Flash sp={sp} />
      {isLimited(ctx) && <p className="note">Every branch shares its products, so this is changed by someone who works at every branch. Your own stock is changed under Stock on hand.</p>}
      <div className="grid-2">
        <form id="product" action={saveProduct}>
          {item && <input type="hidden" name="id" value={item.id} />}
          <Card title="General">
            <label className="field">
              Name
              <input name="name" defaultValue={item?.name} required maxLength={80} />
            </label>
            <div className="form-row">
              <label className="field">
                Category
                <select name="category" defaultValue={item?.category_id ?? ""}>
                  <option value="">No category</option>
                  {d.cats.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Brand
                <input name="brand" defaultValue={item?.brand ?? ""} maxLength={60} />
              </label>
            </div>
            <label className="check">
              <input type="checkbox" name="available" defaultChecked={item?.is_available ?? true} />
              <span>
                On sale
                <small>Untick to take it off the till without removing it.</small>
              </span>
            </label>
          </Card>
          {item && (
            <Card title="Picture" lede="Shown on the product's card on the tills. A picture chosen on a till itself is used where none is set here.">
              <PicturePicker action={setPicture} fields={{ id: item.id }} src={pictureSrc(item.picture_id)} label={item.name} size={96} />
            </Card>
          )}
          <Card title="Price">
            <PriceFields
              showCost={d.mayCost} cost={d.mayCost ? rupees(item?.cost ?? null) : ""} price={item && !item.open_price ? rupees(item.price) : ""} tax={tax} taxes={d.taxes}
              way={item?.open_price ? "open" : item?.sold_by === "weight" ? "weight" : "each"} atTill={!hasLines}
            />
            {hasLines && <p className="muted" style={{ margin: "12px 0 0" }}>A change here reaches the variants that are at this price or cost. One priced differently keeps its own.</p>}
          </Card>
          <Card title="Stock">
            <div className="form-row">
              <label className="field">
                Supplier
                <select name="supplier" defaultValue={item?.supplier_id ?? ""}>
                  <option value="">No supplier</option>
                  {d.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                {d.suppliers.length === 0 && (
                  <span className="help">
                    None yet. Add them under <Link href="/backoffice/suppliers">Suppliers</Link>.
                  </span>
                )}
              </label>
              <label className="field">
                Supplier&apos;s code
                <input name="supplier_code" defaultValue={item?.supplier_code ?? ""} maxLength={60} placeholder="What they call it on an order" />
              </label>
            </div>
            {!hasLines && (
              <div className="form-row">
                <label className="field">
                  Barcode
                  <input name="barcode" defaultValue={item?.barcode ?? ""} maxLength={64} placeholder="Scan it here, or leave empty" autoComplete="off" />
                </label>
                <label className="field">
                  SKU
                  <input name="sku" defaultValue={item?.sku ?? ""} maxLength={60} placeholder="Your own code for it" autoComplete="off" />
                </label>
              </div>
            )}
            {many ? (
              // a reorder level for each branch: each judges its own stock against it
              d.all.map((b) => (
                <div key={b.id} className="form-row">
                  <label className="field">
                    {b.name}: reorder when at or below
                    <input name={"reorder_" + b.id} defaultValue={qtyUnits(at(b.id)?.reorder_point ?? null)} inputMode="decimal" placeholder="No level set" />
                  </label>
                  <label className="field">
                    Usual order quantity
                    <input name={"order_qty_" + b.id} defaultValue={qtyUnits(at(b.id)?.reorder_qty ?? null)} inputMode="decimal" />
                  </label>
                </div>
              ))
            ) : (
            <div className="form-row">
              <label className="field">
                Reorder when at or below
                <input name="reorder" defaultValue={qtyUnits(item?.reorder_point ?? null)} inputMode="decimal" placeholder="No level set" />
              </label>
              <label className="field">
                Usual order quantity
                <input name="order_qty" defaultValue={qtyUnits(item?.reorder_qty ?? null)} inputMode="decimal" />
              </label>
            </div>
            )}
            <label className="check">
              <input type="checkbox" name="track_stock" defaultChecked={item?.track_stock ?? true} />
              <span>
                Counted in stock
                <small>Untick for a service or a bag fee: it then has no quantity.</small>
              </span>
            </label>
          </Card>
        </form>

        <div>
          <Card
            title="Variants"
            lede={item ? "Sizes, colours or anything else it comes in. Each combination is a line with its own barcode, price, cost and stock." : "Save the product, then add its sizes and colours here."}
          >
            {item && hasLines && (
              <form action={addVariant}>
                <input type="hidden" name="id" value={item.id} />
                {working && <input type="hidden" name="store" value={working.id} />}
                <p className="strong" style={{ margin: "0 0 10px" }}>Add a variant</p>
                <div className="form-row" style={{ gridTemplateColumns: `repeat(${optionRows.length}, minmax(0, 1fr))` }}>
                  {optionRows.map((o) => {
                    const n = options.indexOf(o) + 1;
                    return (
                      <label key={n} className="field">
                        {o.name}
                        <input name={`value${n}`} list={`values${n}`} required maxLength={30} autoComplete="off" placeholder={o.values[0]} />
                        <datalist id={`values${n}`}>
                          {o.values.map((v) => (
                            <option key={v} value={v} />
                          ))}
                        </datalist>
                      </label>
                    );
                  })}
                </div>
                <div className="form-row">
                  <label className="field">
                    Barcode
                    <input name="barcode" maxLength={64} autoComplete="off" placeholder="Scan it here, or leave empty" />
                  </label>
                  <label className="field">
                    SKU
                    <input name="sku" maxLength={60} autoComplete="off" placeholder="Your own code for it" />
                  </label>
                </div>
                <div className="form-row">
                  <label className="field">
                    Price (Rs)
                    <input name="price" inputMode="decimal" placeholder={rupees(item.price)} />
                  </label>
                  {d.mayCost && (
                    <label className="field">
                      Cost (Rs)
                      <input name="cost" inputMode="decimal" placeholder={rupees(item.cost)} />
                    </label>
                  )}
                  {item.track_stock && working && (
                    <label className="field">
                      {many ? `In stock at ${working.name}` : "In stock"}
                      <input name="qty" inputMode="decimal" placeholder="0" />
                    </label>
                  )}
                </div>
                <Submit className="btn-sm">Add this variant</Submit>
              </form>
            )}
            {item && hasLines && (
              <details style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--line)" }}>
                <summary className="strong" style={{ cursor: "pointer" }}>Make every combination</summary>
                <p className="muted" style={{ margin: "6px 0 12px" }}>New values here make a line for every combination the product does not have yet.</p>
                {combinations}
              </details>
            )}
            {item && !hasLines && combinations}
            {item && hasLines && (
              <form action={renameValue} style={{ marginTop: 18, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
                <input type="hidden" name="id" value={item.id} />
                <div className="form-row" style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)" }}>
                  <label className="field">
                    Rename a value
                    <select name="from" required defaultValue="">
                      <option value="" disabled>Pick one</option>
                      {optionRows.map((o) => {
                        const n = options.indexOf(o) + 1;
                        return (
                          <optgroup key={n} label={o.name}>
                            {o.values.map((v) => (
                              <option key={v} value={`${n}:${v}`}>{v}</option>
                            ))}
                          </optgroup>
                        );
                      })}
                    </select>
                  </label>
                  <label className="field">
                    Its new name
                    <input name="to" required maxLength={30} autoComplete="off" placeholder="What it should say" />
                    <span className="help">Every line with it is renamed and keeps its barcode, price and stock. Receipts already printed keep the old name.</span>
                  </label>
                </div>
                <label className="check">
                  <input type="checkbox" name="everywhere" />
                  <span>
                    On every product
                    <small>Every other product with an option of the same name and this value is renamed too, as after an import.</small>
                  </span>
                </label>
                <Submit className="btn-sm btn-quiet">Rename</Submit>
              </form>
            )}
          </Card>

          {item && hasLines && byFirst.length > 0 && (
            <Card title={`Pictures by ${options[0].name}`} lede={`One picture for each ${options[0].name.toLowerCase()}: it goes on every line of it, and the tills show it when it is picked. A line given its own below keeps that one until this is changed.`}>
              <div className="picture-grid">
                {byFirst.map((g) => (
                  <PicturePicker key={g.value} action={setPicture} fields={{ id: item.id, option: "1", value: g.value }} src={pictureSrc(g.picture)} label={g.value} size={48} />
                ))}
              </div>
            </Card>
          )}

          {item && !hasLines && missingCodes > 0 && (
            <form action={makeBarcodes} className="bo-toolbar">
              <input type="hidden" name="id" value={item.id} />
              <span className="muted">No maker&apos;s barcode on it?</span>
              <Submit className="btn-sm btn-quiet">Make it an EasyPay barcode</Submit>
            </form>
          )}

          {item && !hasLines && missingSkus > 0 && (
            <form action={makeSkus} className="bo-toolbar">
              <input type="hidden" name="id" value={item.id} />
              <span className="muted">No SKU on it?</span>
              <Submit className="btn-sm btn-quiet">Make one from its name</Submit>
            </form>
          )}

          {item && (
            <form action={removeProduct} className="open-remove" style={{ marginTop: 16 }}>
              <input type="hidden" name="id" value={item.id} />
              <span className="muted">Removing a product keeps the receipts that sold it. It is refused while there is stock.</span>
              <Submit className="btn-link danger">Remove {item.name}</Submit>
            </form>
          )}
        </div>
      </div>

      {item && hasLines && (
        <div className="lines-wide">
          <Card title={`${lines.length} ${lines.length === 1 ? "line" : "lines"}`} lede="Change a barcode, a SKU, a price or a cost, then save the lines. Quantities change under Stock." flush>
            <form action={saveLines}>
              <input type="hidden" name="id" value={item.id} />
              <LinesTools options={optionRows.map((o) => ({ name: o.name, values: o.values }))} chips={lines.length > CHIPS_FROM} mayCost={d.mayCost} />
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Picture</th>
                      <th>Variant</th>
                      <th>Barcode</th>
                      <th>SKU</th>
                      <th className="num">Price (Rs)</th>
                      {d.mayCost && <th className="num">Cost (Rs)</th>}
                      <th className="num">On hand</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((v) => (
                      // its values ride on the row, for the chips above to show only some
                      <tr key={v.id} data-line="" data-o1={v.option_values[0]} data-o2={v.option_values[1]} data-o3={v.option_values[2]}>
                        <td>
                          <PicturePicker action={setPicture} fields={{ id: item.id, variant: v.id }} src={pictureSrc(v.picture_id)} label={v.name} size={32} compact />
                        </td>
                        <td className="strong nowrap">
                          <input type="hidden" name="v" value={v.id} />
                          {v.name}
                        </td>
                        <td><input name={`barcode:${v.id}`} defaultValue={v.barcode ?? ""} maxLength={64} aria-label={`Barcode of ${v.name}`} autoComplete="off" style={{ width: 150 }} /></td>
                        <td><input name={`sku:${v.id}`} defaultValue={v.sku ?? ""} maxLength={60} aria-label={`SKU of ${v.name}`} autoComplete="off" style={{ width: 120 }} /></td>
                        <td className="num"><input name={`price:${v.id}`} defaultValue={rupees(v.price)} required inputMode="decimal" aria-label={`Price of ${v.name}`} className="narrow" /></td>
                        {d.mayCost && <td className="num"><input name={`cost:${v.id}`} defaultValue={rupees(v.cost)} inputMode="decimal" aria-label={`Cost of ${v.name}`} className="narrow" /></td>}
                        <td className="num strong">{v.qty <= 0 ? <span className="badge red">{fmtQty(v.qty)}</span> : fmtQty(v.qty)}</td>
                        <td>
                          <Submit className="btn-link danger" formAction={removeLine.bind(null, v.id)} formNoValidate aria-label={`Remove ${v.name}`}>
                            Remove
                          </Submit>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="card-body bo-toolbar lines-save" style={{ margin: 0 }}>
                <Submit className="btn-sm">Save the lines</Submit>
                {missingCodes > 0 && (
                  <Submit className="btn-sm btn-quiet" formAction={makeBarcodes} formNoValidate>
                    Make barcodes for the {missingCodes === 1 ? "line that has" : `${missingCodes} lines that have`} none
                  </Submit>
                )}
                {missingSkus > 0 && (
                  <Submit className="btn-sm btn-quiet" formAction={makeSkus} formNoValidate>
                    Make SKUs for the {missingSkus === 1 ? "line that has" : `${missingSkus} lines that have`} none
                  </Submit>
                )}
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}
