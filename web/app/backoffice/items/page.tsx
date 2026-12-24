import { redirect } from "next/navigation";
import { isLimited, tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { act, backTo, on, Refused, text, UUID, uuid } from "@/lib/action";
import { parseRs } from "@/lib/money";
import { fmtQty } from "@/lib/report";
import { setItemTax } from "@/lib/saves";
import { money, withDefaults } from "@/lib/settings";
import { Flash, one, PageHead, type Search, startKey, startOf } from "../ui";
import { Submit } from "../busy";
import type { AddonGroup, Tax } from "./editor";
import { type Item, ItemsTable } from "./table";
import { CATEGORY_PICK_JSON, type CategoryPick } from "@/lib/categories";

const PATH = "/backoffice/items";

type ItemRow = {
  id: string;
  name: string;
  price: string;
  open_price: boolean;
  is_available: boolean;
  category_id: string | null;
  cat_name: string | null;
  cat_color: string | null;
  cat_order: number | null;
  sku: string | null;
  barcode: string | null;
  track_stock: boolean;
  tracked: boolean;
  stock_qty: string;
  tax: string | null;
  tax_id: string | null;
  group_ids: string[] | null;
  cost: string | null;
  variants: number;
  variant_codes: string | null;
  parts: { item_id: string; qty: number }[];
  // made of others: how many its counted parts make, in thousandths (null when none of them is counted)
  parts_left: string | null;
};

// What the database answers a list of parts it will not take (migration 0112).
const PART_REFUSED: Record<string, string> = {
  "bad-part": "A part has to be another item, one without variants.",
  "part-has-parts": "A part cannot be made of others itself. Pick an item that is sold as it is.",
  "is-a-part": "This item is a part of another one, so it cannot be made of others.",
  "bad-quantity": "Each part needs a quantity above 0.",
  "bad-payload": "No more than 20 parts.",
};

// The "Made of" rows of the panel: an item and how many of it (1, or 0.5 for
// half), as the database keeps them, in thousandths. Null when a quantity is
// not a number.
function partsOf(f: FormData): { item_id: string; qty: number }[] | null {
  const ids = f.getAll("part_item").map(String);
  const qtys = f.getAll("part_qty").map(String);
  const out: { item_id: string; qty: number }[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (!UUID.test(ids[i])) continue;
    const n = Number((qtys[i] ?? "").replace(",", ".").trim() || "1");
    if (!Number.isFinite(n)) return null;
    out.push({ item_id: ids[i], qty: Math.round(n * 1000) });
  }
  return out;
}

// A shop's lines that have no SKU, every product's at once, get one made from
// the product's name and the line's values (assign_skus_for, migration 0150):
// LSP-10Y. A SKU typed by hand, or made before, is kept.
async function makeSkus() {
  "use server";
  await act("items.edit", PATH, async (c, ctx) => {
    const r = (await c.query(`select assign_skus_for($1, null) as r`, [ctx.tenantId])).rows[0].r as { made: number; like: string | null };
    if (r.made === 0) return "Every line already has a SKU.";
    return `${r.made.toLocaleString("en-US")} ${r.made === 1 ? "SKU" : "SKUs"} made, like ${r.like}. The SKUs that were there are kept.`;
  });
}

// Price and availability are what change day to day, so they are edited in
// the list; everything else is in the item's panel.
async function quickSave(f: FormData) {
  "use server";
  await act("items.edit", backTo(f, PATH), async (c, ctx) => {
    const id = uuid(f, "id");
    const price = parseRs(String(f.get("price") ?? ""));
    // an item whose price is typed at the till has no price in the list to change: only whether it is on sale
    const done = await c.query(
      `update items set price = case when open_price then price else $3::bigint end, is_available = $4
        where tenant_id = $1 and id = $2 and deleted_at is null and (open_price or $3::bigint is not null)`,
      [ctx.tenantId, id, price, on(f, "available")],
    );
    if (done.rowCount === 0) throw new Refused("The price is not a number.");
    return "Item saved.";
  });
}

// Several items at once: off sale when the kitchen runs out of a whole
// section, or back on sale the next morning. Nothing else about them changes.
async function bulkSave(f: FormData) {
  "use server";
  await act("items.edit", backTo(f, PATH), async (c, ctx) => {
    const ids = [...new Set(f.getAll("id").map(String))].filter((v) => UUID.test(v)).slice(0, 2000);
    if (ids.length === 0) throw new Refused("Tick the items first.");
    const available = on(f, "available");
    const done = await c.query(`update items set is_available = $3 where tenant_id = $1 and id = any($2::uuid[]) and deleted_at is null and is_available <> $3`, [
      ctx.tenantId,
      ids,
      available,
    ]);
    const n = done.rowCount ?? 0;
    if (n === 0) return available ? "Those items were already on sale." : "Those items were already sold out.";
    return `${n} ${n === 1 ? "item" : "items"} ${available ? "back on sale" : "marked sold out"}. The tills have it after their next sync.`;
  });
}

// One item, from its panel: what it is called, what it costs, which tax it
// carries, which add-on groups the till offers with it. Saved, it goes back
// to the list as it was; refused, the panel is opened again with the reason.
async function saveItem(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  const editing = UUID.test(id);
  const back = backTo(f, PATH);
  const reopened = `${back}${back.includes("?") ? "&" : "?"}edit=${editing ? id : "new"}`;
  await act(
    "items.edit",
    back,
    async (c, ctx) => {
      if (editing && f.get("remove") === "1") {
        // a Mix grill would go on selling without taking its chicken off the shelf
        const user = await c.query(
          `select name from items where tenant_id = $1 and deleted_at is null and parts @> jsonb_build_array(jsonb_build_object('item_id', $2::text)) order by name limit 1`,
          [ctx.tenantId, id],
        );
        if (user.rowCount) throw new Refused(`It is a part of ${user.rows[0].name}. Take it out of ${user.rows[0].name} first.`);
        await c.query(`update items set deleted_at = now() where tenant_id = $1 and id = $2 and deleted_at is null`, [ctx.tenantId, id]);
        return "Item removed. Receipts that sold it keep its name.";
      }
      const name = text(f, "name", 80);
      const price = parseRs(String(f.get("price") ?? ""));
      const category = String(f.get("category") ?? "");
      const tax = String(f.get("tax") ?? "");
      // its price is typed at the till each time it is sold (migration 0083): it has none of its own
      const open = on(f, "open_price");
      if (!name) throw new Refused("Give the item a name.");
      if (!open && price === null) throw new Refused("The price is not a number.");
      if (!UUID.test(tax)) throw new Refused("Pick the tax this item carries.");
      const groups = f.getAll("group").map(String).filter((g) => UUID.test(g));
      // what a scanner reads off the packet; two items with the same one would leave the till guessing
      const barcode = text(f, "barcode", 64).replace(/\s+/g, "") || null;
      if (barcode) {
        const taken = await c.query(`select name from items where tenant_id = $1 and barcode = $2 and deleted_at is null and ($3::uuid is null or id <> $3::uuid) limit 1`, [
          ctx.tenantId,
          barcode,
          editing ? id : null,
        ]);
        if (taken.rowCount) throw new Refused(`${taken.rows[0].name} already has that barcode.`);
      }
      let item = id;
      if (editing) {
        await c.query(
          `update items set name = $3, price = $4, category_id = $5, is_available = $6, track_stock = $7, barcode = $8, open_price = $9
            where tenant_id = $1 and id = $2 and deleted_at is null`,
          [ctx.tenantId, id, name, open ? 0 : price, UUID.test(category) ? category : null, on(f, "available"), on(f, "track_stock"), barcode, open],
        );
      } else {
        const r = await c.query(
          `insert into items (tenant_id, category_id, name, price, is_available, track_stock, barcode, open_price) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [ctx.tenantId, UUID.test(category) ? category : null, name, open ? 0 : price, on(f, "available"), on(f, "track_stock"), barcode, open],
        );
        item = r.rows[0].id as string;
      }
      // refused, everything above is undone with it: the item is as it was
      if (!(await setItemTax(c, ctx.tenantId, item, tax))) throw new Refused("That tax is no longer there. Pick the tax this item carries.");
      await c.query(`update item_modifier_groups set deleted_at = now() where tenant_id = $1 and item_id = $2 and not (group_id = any($3::uuid[])) and deleted_at is null`, [ctx.tenantId, item, groups]);
      await c.query(
        `insert into item_modifier_groups (tenant_id, item_id, group_id)
           select $1, $2, g.id from modifier_groups g where g.tenant_id = $1 and g.deleted_at is null and g.id = any($3::uuid[])
         on conflict (item_id, group_id) do update set deleted_at = null`,
        [ctx.tenantId, item, groups],
      );
      // what it is made of (0112), when the panel showed it; the rules are the database's
      if (f.get("parts_sent") === "1") {
        const parts = partsOf(f);
        if (parts === null) throw new Refused("A part's quantity is not a number.");
        // refused, everything above is undone with it, as for the tax
        await c.query(`select item_set_parts($1, $2, $3::jsonb)`, [ctx.tenantId, item, JSON.stringify(parts)]).catch((e: Error) => {
          throw PART_REFUSED[e.message] ? new Refused(PART_REFUSED[e.message]) : e;
        });
      }
      return `${name} saved.`;
    },
    reopened,
  );
}

export default async function ItemsPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  // Every item comes down once, with what its panel needs, and so do the
  // choices the panel offers: the table finds, filters and sorts in the
  // browser, and the panel opens without asking the server for anything.
  const d = await readTenant(ctx, async (c) => ({
    // the settings and the three lists in one trip
    menu: (
      await c.query(
        `select (select data from pos_settings where tenant_id = $1 and deleted_at is null) as settings,
                ${CATEGORY_PICK_JSON} as cats,
                coalesce((select json_agg(json_build_object('id', t.id, 'name', t.name, 'rate_bp', t.rate_bp, 'type', t.type, 'is_default', t.is_default)
                                          order by t.is_default desc, t.rate_bp desc, t.name)
                            from taxes t where t.tenant_id = $1 and t.deleted_at is null), '[]'::json) as taxes,
                coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name, 'n',
                                            (select count(*) from modifiers m where m.tenant_id = g.tenant_id and m.group_id = g.id and m.deleted_at is null)) order by g.name)
                            from modifier_groups g where g.tenant_id = $1 and g.deleted_at is null), '[]'::json) as groups`,
        [ctx.tenantId],
      )
    ).rows[0] as { settings: unknown; cats: CategoryPick[]; taxes: Tax[]; groups: AddonGroup[] },
    items: (
      await c.query(
        `select i.id, i.name, i.price, i.open_price, i.is_available, i.category_id, i.sku, i.barcode, i.track_stock, i.cost,
                (select count(*)::int from item_variants v where v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null) as variants,
                (select string_agg(concat_ws(' ', v.sku, v.barcode), ' ') from item_variants v
                  where v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null) as variant_codes,
                case when cp.id is null then c.name else cp.name || ' › ' || c.name end as cat_name, c.color as cat_color, coalesce(cp.sort_order, c.sort_order) as cat_order,
                (i.track_stock or coalesce(c.is_stock, false)) as tracked, stock_seen(i.tenant_id, i.id, i.stock_qty) as stock_qty,
                (select string_agg(t.name, ', ') from item_taxes it join taxes t on t.tenant_id = it.tenant_id and t.id = it.tax_id
                  where it.tenant_id = i.tenant_id and it.item_id = i.id and it.deleted_at is null) as tax,
                (select it.tax_id from item_taxes it where it.tenant_id = i.tenant_id and it.item_id = i.id and it.deleted_at is null limit 1) as tax_id,
                array(select g.group_id from item_modifier_groups g where g.tenant_id = i.tenant_id and g.item_id = i.id and g.deleted_at is null) as group_ids,
                i.parts,
                (select (min(floor(greatest(stock_seen(p.tenant_id, p.id, p.stock_qty), 0)::numeric / (e->>'qty')::numeric)) * 1000)::bigint
                   from jsonb_array_elements(i.parts) e
                   join items p on p.tenant_id = i.tenant_id and p.id = (e->>'item_id')::uuid
                   left join categories pc on pc.tenant_id = p.tenant_id and pc.id = p.category_id
                  where p.track_stock or coalesce(pc.is_stock, false)) as parts_left
           from items i left join categories c on c.id = i.category_id and c.tenant_id = i.tenant_id
                        left join categories cp on cp.id = c.parent_id and cp.tenant_id = c.tenant_id
          where i.deleted_at is null and i.tenant_id = $1
          order by c.sort_order nulls last, c.name nulls last, i.name`,
        [ctx.tenantId],
      )
    ).rows as ItemRow[],
    // cost and margin are worked out, and sent to the browser, only for someone who may see cost
    costs: (await c.query(`select has_perm($1, 'costs.view') as ok`, [ctx.employeeId])).rows[0].ok as boolean,
    // a shop's lines with no SKU: a product without lines, or a line
    noSku:
      ctx.mode === "retail"
        ? ((
            await c.query(
              `select ((select count(*) from items i
                        where i.tenant_id = $1 and i.deleted_at is null and nullif(btrim(i.sku), '') is null
                          and not exists (select 1 from item_variants v where v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null))
                    + (select count(*) from item_variants v join items i on i.tenant_id = v.tenant_id and i.id = v.item_id
                        where v.tenant_id = $1 and v.deleted_at is null and i.deleted_at is null and nullif(btrim(v.sku), '') is null))::int as n`,
              [ctx.tenantId],
            )
          ).rows[0].n as number)
        : 0,
  }));
  const decimals = withDefaults(d.menu.settings).decimals;
  // what the shop keeps of the price once the tax in it and the cost are taken out, in percent
  const margin = (r: ItemRow): string | null => {
    if (r.cost === null) return null;
    const t = d.menu.taxes.find((x) => x.id === r.tax_id);
    const net = t && t.type === "included" ? Number(r.price) / (1 + t.rate_bp / 10000) : Number(r.price);
    return net > 0 ? `${(((net - Number(r.cost)) / net) * 100).toFixed(1)}%` : null;
  };
  const items: Item[] = d.items.map((r) => ({
    id: r.id,
    name: r.name,
    price: Number(r.price),
    // one whose price is typed at the till has none to show
    shown: r.open_price ? "At the till" : money(Number(r.price), decimals),
    open_price: r.open_price,
    is_available: r.is_available,
    cat_id: r.category_id,
    cat: r.cat_name,
    cat_color: r.cat_color,
    cat_order: r.cat_order ?? Number.MAX_SAFE_INTEGER,
    sku: r.sku?.trim() || null,
    barcode: r.barcode?.trim() || null,
    tax: r.tax,
    addons: r.group_ids?.length ?? 0,
    // made of others, it has what its scarcest counted part makes
    stock: r.parts.length > 0 ? (r.parts_left === null ? null : Number(r.parts_left)) : r.tracked ? Number(r.stock_qty) : null,
    stock_shown: fmtQty(Number(r.parts.length > 0 ? (r.parts_left ?? 0) : r.stock_qty)),
    parts: r.parts.map((p) => ({ id: p.item_id, qty: p.qty })),
    tax_id: r.tax_id,
    group_ids: r.group_ids ?? [],
    own_stock: r.track_stock,
    cost_shown: !d.costs || r.cost === null ? null : money(Number(r.cost), decimals),
    margin_shown: d.costs ? margin(r) : null,
    variants: r.variants,
    codes: r.variant_codes ?? "",
  }));
  // The Categories page and the search link here with ?category= and
  // ?edit=<item>; `cat` is the older spelling of the first.
  const start = startOf({ ...sp, category: one(sp.category) || one(sp.cat) }, "q", "category", "status", "sort", "open", "edit");
  // a shop's product has a page of its own: an address that asks for the panel is sent there
  if (ctx.mode === "retail" && (start.edit === "new" || UUID.test(start.edit))) redirect(`${PATH}/${start.edit}`);
  return (
    <div>
      <PageHead
        title={ctx.mode === "retail" ? "Products" : "Items"}
        lede={
          ctx.mode === "retail"
            ? "What the till sells. Find a product, change its price or take it off sale in the list; tap its name for the rest: its tax, category and barcode."
            : "What the till sells. Find an item, change its price or take it off sale in the list; tap its name for the rest: its tax, add-ons, category and barcode."
        }
      />
      {isLimited(ctx) && (
        <p className="note">
          Every branch shares {ctx.mode === "retail" ? "the products" : "the menu"} and the prices, so they are changed by someone who works at every branch. The stock here is {(ctx.scopeNames ?? []).length > 1 ? "your branches'" : "your own branch's"}.
        </p>
      )}
      {/* a save the panel was refused says why in the panel, which is open again */}
      {!(one(sp.err) && (start.edit === "new" || items.some((i) => i.id === start.edit))) && <Flash sp={sp} />}
      {d.noSku > 0 && (
        <form action={makeSkus} className="bo-toolbar">
          <span className="muted">{d.noSku === 1 ? "1 line has no SKU." : `${d.noSku.toLocaleString("en-US")} lines have no SKU.`}</span>
          <Submit className="btn-sm btn-quiet">{d.noSku === 1 ? "Make it from the name" : "Make their SKUs from the names"}</Submit>
        </form>
      )}
      {/* Keyed by what the address asks for: arriving from the search or the
          Categories page with another ?category= starts the table again from it. */}
      <ItemsTable
        key={startKey(sp, start)}
        mode={ctx.mode}
        showCost={d.costs}
        items={items}
        cats={d.menu.cats}
        taxes={d.menu.taxes}
        groups={d.menu.groups}
        start={start}
        problem={one(sp.err)}
        quickSave={quickSave}
        bulkSave={bulkSave}
        saveItem={saveItem}
      />
    </div>
  );
}
