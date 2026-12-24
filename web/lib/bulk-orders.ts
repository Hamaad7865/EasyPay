import { type Db, may, branchesOf, Refusal, sendTransfer, type Who } from "./stock-between";

// One supplier order for all branches (docs/superpowers/specs/2026-12-23-many-branches-design.md, section 9): written
// as a draft, filled from what the branches are low on, sent as a purchase order at each branch or at the one it is
// all delivered to, and shared out from there. A purchase order is made, sent and cancelled by its own functions
// (po_save, po_send, po_cancel, 0074). lib/bulk.ts has the words and figures of it, lib/stock-between.ts the transfers.
// Every function runs inside its caller's transaction; what is refused is a code that bulkProblem says in words.

const refuse = (code: string): never => {
  throw new Refusal(code);
};

// Head office's: somebody who orders, and works at every branch.
async function headOffice(c: Db, who: Who): Promise<void> {
  if (!(await may(c, who, "stock.receive"))) refuse("forbidden");
  if ((await branchesOf(c, who.employee)) !== null) refuse("company-only");
}

type Order = { number: string; status: string; supplier_id: string; deliver: "each" | "one"; deliver_to: string | null; expected_on: string | null; note: string | null };

async function order(c: Db, who: Who, id: string, lock = true): Promise<Order> {
  const o: Order | undefined = (
    await c.query(
      `select number, status, supplier_id, deliver, deliver_to, expected_on::text, note from bulk_orders where tenant_id = $1 and id = $2 and deleted_at is null${lock ? " for update" : ""}`,
      [who.tenant, id],
    )
  ).rows[0];
  return o ?? refuse("unknown-order");
}
async function draft(c: Db, who: Who, id: string): Promise<Order> {
  const o = await order(c, who, id);
  if (o.status !== "draft") refuse("not-draft");
  return o;
}

export type BulkLine = { item_id: string; variant_id: string | null; unit_cost: number; at: Record<string, number> };
export type BulkDraft = { id?: string | null; supplier: string; deliver: "each" | "one"; deliverTo?: string | null; expected?: string | null; note?: string | null; lines: BulkLine[] };

const keyOf = (item: string, variant: string | null) => `${item}:${variant ?? ""}`.toLowerCase();

// Writes the draft, a new one or the one of this id, whose lines are then these.
export async function saveBulk(c: Db, who: Who, d: BulkDraft): Promise<{ id: string; number: string }> {
  await headOffice(c, who);
  const to = d.deliver === "one" ? (d.deliverTo ?? null) : null;
  // a line needs a product and a cost, no quantity below nothing, and a product is on it once
  const seen = new Set<string>();
  for (const l of d.lines) {
    const key = keyOf(l.item_id, l.variant_id);
    if (!l.item_id || !(l.unit_cost >= 0) || Object.values(l.at).some((q) => q < 0) || seen.has(key)) refuse("bad-line");
    seen.add(key);
  }
  if (!(await c.query(`select 1 from suppliers where tenant_id = $1 and id = $2 and deleted_at is null`, [who.tenant, d.supplier])).rows.length) refuse("unknown-supplier");
  const live = new Set((await c.query(`select id from stores where tenant_id = $1 and deleted_at is null`, [who.tenant])).rows.map((s) => s.id as string));
  if (d.deliver === "one" && !(to && live.has(to.toLowerCase()))) refuse("unknown-store");

  let id = d.id ?? null;
  let number: string;
  if (id === null) {
    number = (await c.query(`select next_doc_number($1, 'bulk') as number`, [who.tenant])).rows[0].number;
    id = (
      await c.query(
        `insert into bulk_orders (tenant_id, number, supplier_id, deliver, deliver_to, expected_on, note, created_by)
           values ($1, $2, $3, $4, $5, $6, nullif(btrim(coalesce($7, '')), ''), $8) returning id`,
        [who.tenant, number, d.supplier, d.deliver, to, d.expected ?? null, d.note ?? null, who.employee],
      )
    ).rows[0].id as string;
  } else {
    number = (await draft(c, who, id)).number;
    await c.query(
      `update bulk_orders set supplier_id = $2, deliver = $3, deliver_to = $4, expected_on = $5, note = nullif(btrim(coalesce($6, '')), '') where id = $1`,
      [id, d.supplier, d.deliver, to, d.expected ?? null, d.note ?? null],
    );
    await c.query(`delete from bulk_order_lines where tenant_id = $1 and bulk_id = $2`, [who.tenant, id]);
  }
  if (d.lines.length === 0) return { id, number };

  await c.query(
    `select stock_line_ok($1, l.item, l.variant) from (select (x.v ->> 'item_id')::uuid as item, (x.v ->> 'variant_id')::uuid as variant
        from jsonb_array_elements($2::jsonb) with ordinality as x(v, n) order by x.n) l`,
    [who.tenant, JSON.stringify(d.lines.map(({ item_id, variant_id }) => ({ item_id, variant_id })))],
  );
  const lines = d.lines.map((l) => ({ ...l, id: crypto.randomUUID() as string }));
  const splits = lines.flatMap((l) => Object.entries(l.at).filter(([, qty]) => qty > 0).map(([store, qty]) => ({ line: l.id, store, qty })));
  if (splits.some((s) => !live.has(s.store.toLowerCase()))) refuse("unknown-store");
  await addLines(c, who, id, lines);
  await addSplits(c, who, splits);
  return { id, number };
}

const addLines = (c: Db, who: Who, bulk: string, lines: { id: string; item_id: string; variant_id: string | null; unit_cost: number | string }[]) =>
  c.query(
    `insert into bulk_order_lines (id, tenant_id, bulk_id, item_id, variant_id, unit_cost)
       select l.id, $1, $2, l.item_id, l.variant_id, l.unit_cost from jsonb_to_recordset($3::jsonb) as l(id uuid, item_id uuid, variant_id uuid, unit_cost numeric)`,
    [who.tenant, bulk, JSON.stringify(lines.map(({ id, item_id, variant_id, unit_cost }) => ({ id, item_id, variant_id, unit_cost })))],
  );
// How many were added: a branch that has a quantity of the line already keeps it.
const addSplits = async (c: Db, who: Who, splits: { line: string; store: string; qty: number }[]): Promise<number> =>
  (
    await c.query(
      `insert into bulk_order_splits (tenant_id, line_id, store_id, qty)
         select $1, p.line, p.store, p.qty from jsonb_to_recordset($2::jsonb) as p(line uuid, store uuid, qty int)
       on conflict (tenant_id, line_id, store_id) do nothing`,
      [who.tenant, JSON.stringify(splits)],
    )
  ).rowCount ?? 0;

// Adds to a draft what each branch is low on of this supplier's products: at or below its reorder level once what is
// coming has come. It buys the reorder quantity, or what brings the branch back to its level, one at least. What was
// typed is left as it is. Says how many quantities were added.
export async function fillLow(c: Db, who: Who, id: string): Promise<number> {
  await headOffice(c, who);
  const { supplier_id } = await draft(c, who, id);
  const low = (
    await c.query(
      `select n.store_id as store, n.item_id, n.variant_id, n.qty, n.coming, n.reorder_point as point, n.reorder_qty as buy, greatest(coalesce(v.cost, i.cost, 0), 0)::text as cost
         from restock_lines() n
         join items i on i.tenant_id = $1 and i.id = n.item_id and i.supplier_id = $2
         left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
         left join item_variants v on v.tenant_id = $1 and v.id = n.variant_id
        where n.reorder_point is not null and n.qty + n.coming <= n.reorder_point and (i.track_stock or coalesce(c.is_stock, false))
          -- a line left from before the product had sizes is not one that can be ordered
          and (n.variant_id is not null or not exists (select 1 from item_variants x where x.tenant_id = $1 and x.item_id = n.item_id and x.deleted_at is null))
        order by n.item_id, n.variant_id nulls first, n.store_id`,
      [who.tenant, supplier_id],
    )
  ).rows as { store: string; item_id: string; variant_id: string | null; qty: number | string; coming: number | string; point: number | string; buy: number | string | null; cost: string }[];
  if (low.length === 0) return 0;
  const has = new Map<string, string>(
    (await c.query(`select id, item_id, variant_id from bulk_order_lines where tenant_id = $1 and bulk_id = $2`, [who.tenant, id])).rows.map((l) => [keyOf(l.item_id, l.variant_id), l.id]),
  );
  const fresh: { id: string; item_id: string; variant_id: string | null; unit_cost: string }[] = [];
  const splits = low.map((n) => {
    const key = keyOf(n.item_id, n.variant_id);
    let line = has.get(key);
    if (!line) {
      line = crypto.randomUUID() as string;
      has.set(key, line);
      fresh.push({ id: line, item_id: n.item_id, variant_id: n.variant_id, unit_cost: n.cost });
    }
    return { line, store: n.store, qty: Number(n.buy) || Math.max(Number(n.point) - Number(n.qty) - Number(n.coming), 1000) };
  });
  await addLines(c, who, id, fresh);
  return addSplits(c, who, splits);
}

// Sent: a purchase order at each branch that gets something, or one for all of it where it is delivered. Says how many.
export async function sendBulk(c: Db, who: Who, id: string): Promise<number> {
  await headOffice(c, who);
  const o = await draft(c, who, id);
  const parts = (
    await c.query(
      `select l.item_id, l.variant_id, l.unit_cost::text as unit_cost, p.store_id as store, p.qty, s.deleted_at is null as live
         from bulk_order_lines l join bulk_order_splits p on p.tenant_id = l.tenant_id and p.line_id = l.id
         join stores s on s.tenant_id = p.tenant_id and s.id = p.store_id
        where l.tenant_id = $1 and l.bulk_id = $2 order by l.item_id, l.variant_id nulls first`,
      [who.tenant, id],
    )
  ).rows as { item_id: string; variant_id: string | null; unit_cost: string; store: string; qty: number; live: boolean }[];
  if (parts.some((p) => !p.live)) refuse("unknown-store");
  if (parts.length === 0) refuse("no-lines");

  // what each purchase order asks for, a product once
  const orders = new Map<string, Map<string, { item_id: string; variant_id: string | null; qty: number; unit_cost: string }>>();
  for (const p of parts) {
    const store = o.deliver === "one" ? (o.deliver_to as string) : p.store;
    const lines = orders.get(store) ?? new Map();
    orders.set(store, lines);
    const key = keyOf(p.item_id, p.variant_id);
    const line = lines.get(key);
    if (line) line.qty += p.qty;
    else lines.set(key, { item_id: p.item_id, variant_id: p.variant_id, qty: p.qty, unit_cost: p.unit_cost });
  }
  // in the order the branches were made: they are numbered in it
  const made = (
    await c.query(
      `select (po_save($1, $2, null, s.id, $3, $4::date, $5, s.lines) ->> 'id')::uuid as id
         from (select s.id, x.lines from jsonb_to_recordset($6::jsonb) as x(store uuid, lines jsonb)
                 join stores s on s.tenant_id = $1 and s.id = x.store order by s.created_at, s.id) s`,
      [who.tenant, who.employee, o.supplier_id, o.expected_on, o.note, JSON.stringify([...orders].map(([store, lines]) => ({ store, lines: [...lines.values()] })))],
    )
  ).rows.map((r) => r.id as string);
  await c.query(`update purchase_orders set bulk_id = $2 where tenant_id = $1 and id = any($3::uuid[])`, [who.tenant, id, made]);
  await c.query(`select po_send($1, o.id) from (select id from unnest($2::uuid[]) with ordinality as x(id, n) order by x.n) o`, [who.tenant, made]);
  // a product nobody ordered any of is off it
  await c.query(
    `delete from bulk_order_lines l where l.tenant_id = $1 and l.bulk_id = $2 and not exists (select 1 from bulk_order_splits p where p.tenant_id = $1 and p.line_id = l.id)`,
    [who.tenant, id],
  );
  await c.query(`update bulk_orders set status = 'sent', sent_at = now() where id = $1`, [id]);
  return made.length;
}

// Cancelled at every branch; once something has arrived at one of them, not at all (po_cancel says so).
export async function cancelBulk(c: Db, who: Who, id: string): Promise<void> {
  await headOffice(c, who);
  if ((await order(c, who, id)).status === "cancelled") refuse("not-open");
  await c.query(
    `select po_cancel($1, o.id) from (select id from purchase_orders where tenant_id = $1 and bulk_id = $2 and deleted_at is null and status <> 'cancelled' order by id) o`,
    [who.tenant, id],
  );
  await c.query(`update bulk_orders set status = 'cancelled' where id = $1`, [id]);
}

export type SplitLine = { store: string; item: string; variant: string | null; qty: number };

// What was all delivered to one branch, sent on to the others: a transfer to each. `seen` is how many had left when
// the page was drawn, so that pressed twice it goes once. Says how many transfers were made.
export async function splitBulk(c: Db, who: Who, id: string, lines: SplitLine[], seen: number): Promise<number> {
  // two at once wait their turn here, and the second sees what the first sent
  await c.query(`select pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))`, [id]);
  const o = await order(c, who, id, false);
  if (o.deliver !== "one" || o.status !== "sent") refuse("not-open");
  const left = (await c.query(`select count(*)::int as n from stock_transfers where tenant_id = $1 and bulk_id = $2`, [who.tenant, id])).rows[0].n;
  if (left !== seen) refuse("split-changed");
  const on = new Set((await c.query(`select item_id, variant_id from bulk_order_lines where tenant_id = $1 and bulk_id = $2`, [who.tenant, id])).rows.map((l) => keyOf(l.item_id, l.variant_id)));
  if (lines.some((l) => !on.has(keyOf(l.item, l.variant)))) refuse("unknown-line");
  const going = lines.filter((l) => l.qty > 0);
  const stores = [...new Set(going.map((l) => l.store.toLowerCase()))].sort();
  if (stores.length === 0) refuse("no-lines");
  for (const store of stores) {
    await sendTransfer(c, who, {
      from: o.deliver_to,
      to: store,
      lines: going.filter((l) => l.store.toLowerCase() === store).map(({ item, variant, qty }) => ({ item, variant, qty })),
      note: `From order ${o.number}`,
      bulk: id,
    });
  }
  return stores.length;
}
