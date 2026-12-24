// Stock between branches: a transfer sent, received or called back, and a request asked or closed
// (docs/superpowers/specs/2026-12-23-many-branches-design.md, sections 3 and 4). The rules are here and the database is
// asked in plain SQL; what stays there is the stock engine these call (stock_level_for and stock_move, 0067), the
// numbering of papers (next_doc_number), and what guards the rows whoever writes them (0160, 0161).
//
// The back office (its transfer pages, and an order for all branches) and the till API (hello.ts, by way of
// till-transfers.ts) share this file, so it imports nothing. Every function runs inside its caller's transaction, as
// the tenant's role, and a refusal is thrown before the caller commits.

// A connection with a transaction open on it: pg's own client, or what stands in for one.
export type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };

// What a rule here refuses, by its code: transferProblem and bulkProblem say it in words, a till is answered with it.
export class Refusal extends Error {}
const refuse = (code: string): never => {
  throw new Refusal(code);
};

// Who does it. `word` is whoever else said yes: the manager whose PIN was typed at the till.
export type Who = { tenant: string; employee: string; word?: string | null };
export type StockLine = { item: string; variant: string | null; qty: number };

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

// The branches somebody works at, null for every one.
export async function branchesOf(c: Db, employee: string): Promise<string[] | null> {
  return (await c.query(`select employee_branches($1) as at`, [employee])).rows[0].at;
}
const works = (at: string[] | null, store: string) => at === null || at.some((id) => same(id, store));

// Whether they, or whoever gave their word, have one of these permissions.
export async function may(c: Db, who: Who, ...perms: string[]): Promise<boolean> {
  const r = await c.query(
    `select coalesce(bool_or(has_perm($1::uuid, p) or ($2::uuid is not null and has_perm($2::uuid, p))), false) as ok from unnest($3::text[]) p`,
    [who.employee, who.word ?? null, perms],
  );
  return r.rows[0].ok;
}

// Two branches of the account's, and not the same one.
async function twoBranches(c: Db, who: Who, a: string | null, b: string | null): Promise<void> {
  if (!a || !b) return refuse("unknown-store");
  if (same(a, b)) return refuse("same-branch");
  const r = await c.query(`select count(*)::int as n from stores where tenant_id = $1 and id = any($2::uuid[]) and deleted_at is null`, [who.tenant, [a, b]]);
  if (r.rows[0].n !== 2) refuse("unknown-store");
}

// The lines, a product or a variant once each, every one of them counted stock. They come back in the one order every
// change of stock takes its levels in, so two that touch the same products wait for each other and never cross.
async function counted(c: Db, who: Who, lines: StockLine[]): Promise<StockLine[]> {
  if (!Array.isArray(lines) || lines.length === 0) refuse("no-lines");
  if (lines.some((l) => !l.item || l.qty === null || l.qty === undefined || l.qty <= 0)) refuse("bad-quantity");
  const r = await c.query(
    `select l.item, l.variant, l.qty, stock_line_ok($1, l.item, l.variant)
       from (select item, variant, sum(qty)::int as qty from jsonb_to_recordset($2::jsonb) as x(item uuid, variant uuid, qty int)
              group by item, variant order by item, variant nulls first) l`,
    [who.tenant, JSON.stringify(lines)],
  );
  return r.rows.map((l) => ({ item: l.item, variant: l.variant, qty: l.qty }));
}

// Locks the level of each line at a branch, in the order given, and says what each holds.
async function levels(c: Db, who: Who, store: string, lines: { item: string; variant: string | null }[]): Promise<number[]> {
  const r = await c.query(
    `select (stock_level_for($1, $2, l.item, l.variant)).qty as qty
       from (select (x.v ->> 'item')::uuid as item, (x.v ->> 'variant')::uuid as variant
               from jsonb_array_elements($3::jsonb) with ordinality as x(v, n) order by x.n) l`,
    [who.tenant, store, JSON.stringify(lines.map((l) => ({ item: l.item, variant: l.variant })))],
  );
  return r.rows.map((l) => l.qty);
}

// `cost` is what one costs as the database wrote it, never made a number here; null moves it at the branch's average.
type Move = { item: string; variant: string | null; qty: number; reason: string; cost: string | null; ref: string; note: string };

// Moves stock at a branch, one move after the other as given. Its levels are locked by then (levels).
async function move(c: Db, who: Who, store: string, paper: string, moves: Move[]): Promise<string[]> {
  const r = await c.query(
    `select stock_move($1, $2, l.item, l.variant, l.qty, l.reason, l.cost, l.ref, $3, $4, l.note) as id
       from (select (x.v ->> 'item')::uuid as item, (x.v ->> 'variant')::uuid as variant, (x.v ->> 'qty')::int as qty, x.v ->> 'reason' as reason,
                    (x.v ->> 'cost')::numeric as cost, x.v ->> 'ref' as ref, x.v ->> 'note' as note
               from jsonb_array_elements($5::jsonb) with ordinality as x(v, n) order by x.n) l`,
    [who.tenant, store, paper, who.employee, JSON.stringify(moves)],
  );
  return r.rows.map((m) => m.id);
}
const costOf = (unit: string) => (Number(unit) === 0 ? null : unit);

const numberOf = async (c: Db, who: Who, kind: "transfer" | "request") => (await c.query(`select next_doc_number($1, $2) as number`, [who.tenant, kind])).rows[0].number as string;
const storeName = async (c: Db, id: string) => (await c.query(`select name from stores where id = $1`, [id])).rows[0]?.name as string;

export type Sending = {
  id?: string; // the paper's own id: a till gives it, so that sent twice it is one
  from: string | null;
  to: string | null;
  lines: StockLine[];
  note?: string | null;
  request?: string | null; // the request it answers
  bulk?: string | null; // the order for all branches it is part of
};

// It leaves the sending branch now, and nobody holds it until the other says what arrived.
export async function sendTransfer(c: Db, who: Who, s: Sending): Promise<{ id: string; number: string }> {
  const id = s.id ?? crypto.randomUUID();
  if (!(await may(c, who, "stock.adjust"))) refuse("forbidden");
  await twoBranches(c, who, s.from, s.to);
  const from = s.from as string, to = s.to as string;
  if (!works(await branchesOf(c, who.employee), from)) refuse("other-branch");
  if (s.request) {
    const asked = (await c.query(`select status, from_store, for_store from stock_requests where tenant_id = $1 and id = $2 for update`, [who.tenant, s.request])).rows[0];
    if (!asked || asked.status !== "open") refuse("request-closed");
    if (!same(asked.from_store, from) || !same(asked.for_store, to)) refuse("request-other-branch");
  }

  // every level first, in one order, looked at under its lock; then the moves (0138 says why)
  const lines = await counted(c, who, s.lines);
  const held = await levels(c, who, from, lines);
  const short = lines.findIndex((l, n) => held[n] < l.qty);
  if (short >= 0) refuse(`not-enough-stock:${lines[short].item}:${held[short]}`);

  const toName = await storeName(c, to);
  const number = await numberOf(c, who, "transfer");
  await c.query(
    `insert into stock_transfers (id, tenant_id, number, from_store, to_store, note, employee_id, status, bulk_id)
       values ($1, $2, $3, $4, $5, nullif(btrim(coalesce($6, '')), ''), $7, 'sent', $8)`,
    [id, who.tenant, number, from, to, s.note ?? null, who.employee, s.bulk ?? null],
  );
  const note = `Transfer ${number} to ${toName}`;
  const moved = await move(c, who, from, id, lines.map((l) => ({ ...l, qty: -l.qty, reason: "transfer_out", cost: null, ref: "transfer", note })));
  // each line keeps what one cost where it left from: it is worth that where it arrives
  await c.query(
    `insert into stock_transfer_lines (tenant_id, transfer_id, item_id, variant_id, qty, unit_cost)
       select $1, $2, m.item_id, m.variant_id, -m.qty, m.unit_cost from stock_movements m
        where m.tenant_id = $1 and m.id = any($3::uuid[]) order by m.item_id, m.variant_id nulls first`,
    [who.tenant, id, moved],
  );
  if (s.request) {
    await c.query(`update stock_requests set status = 'sent', transfer_id = $2, closed_at = now(), closed_by = $3 where id = $1`, [s.request, id, who.employee]);
  }
  return { id, number };
}

type Paper = { number: string; status: string; from_store: string; to_store: string };
type PaperLine = { id: string; item: string; variant: string | null; qty: number; cost: string };

// The transfer, locked: one that is still on its way, for somebody who works at the end of it that `at` names.
async function onItsWay(c: Db, who: Who, id: string, at: "from_store" | "to_store"): Promise<Paper> {
  const t: Paper | undefined = (
    await c.query(`select number, status, from_store, to_store from stock_transfers where tenant_id = $1 and id = $2 and deleted_at is null for update`, [who.tenant, id])
  ).rows[0];
  if (!t) return refuse("unknown-transfer");
  if (!works(await branchesOf(c, who.employee), t[at])) refuse("other-branch");
  if (t.status !== "sent") refuse("not-on-its-way");
  return t;
}
const linesOn = async (c: Db, who: Who, id: string): Promise<PaperLine[]> =>
  (
    await c.query(
      `select id, item_id as item, variant_id as variant, qty, unit_cost::text as cost from stock_transfer_lines
        where tenant_id = $1 and transfer_id = $2 order by item_id, variant_id nulls first`,
      [who.tenant, id],
    )
  ).rows;
const closed = (c: Db, who: Who, id: string, status: "received" | "cancelled") =>
  c.query(`update stock_transfers set status = $2, closed_at = now(), closed_by = $3 where id = $1`, [id, status, who.employee]);

// `got`: what arrived of each line; one that is not named arrived whole. What did not arrive is written off at the
// branch it was sent to, under who counted it. Says on how many lines that was.
export async function receiveTransfer(c: Db, who: Who, id: string, got: { line: string | null; qty: number | null }[]): Promise<number> {
  if (!(await may(c, who, "stock.receive", "stock.adjust"))) refuse("forbidden");
  const t = await onItsWay(c, who, id, "to_store");
  const lines = await linesOn(c, who, id);
  const arrived = new Map(lines.map((l) => [l.id, l.qty]));
  for (const g of got) {
    const l = lines.find((x) => same(x.id, g.line));
    if (!l || g.qty === null || g.qty < 0 || g.qty > l.qty) return refuse("bad-quantity");
    // named twice, the smaller stands
    arrived.set(l.id, Math.min(arrived.get(l.id) as number, g.qty));
  }

  await levels(c, who, t.to_store, lines);
  const note = `Transfer ${t.number} from ${await storeName(c, t.from_store)}`;
  const moves: Move[] = [];
  let short = 0;
  for (const l of lines) {
    const lost = l.qty - (arrived.get(l.id) as number);
    moves.push({ item: l.item, variant: l.variant, qty: l.qty, reason: "transfer_in", cost: costOf(l.cost), ref: "transfer", note });
    if (lost > 0) {
      moves.push({ item: l.item, variant: l.variant, qty: -lost, reason: "lost", cost: null, ref: "transfer_short", note: `${note}: sent and did not arrive` });
      short++;
    }
  }
  await move(c, who, t.to_store, id, moves);
  await c.query(
    `update stock_transfer_lines l set received_qty = g.qty from jsonb_to_recordset($2::jsonb) as g(id uuid, qty int) where l.tenant_id = $1 and l.id = g.id`,
    [who.tenant, JSON.stringify([...arrived].map(([line, qty]) => ({ id: line, qty })))],
  );
  await closed(c, who, id, "received");
  return short;
}

// Called back by the branch that sent it: it is on its shelf again, at what it was worth when it left.
export async function cancelTransfer(c: Db, who: Who, id: string): Promise<void> {
  if (!(await may(c, who, "stock.adjust"))) refuse("forbidden");
  const t = await onItsWay(c, who, id, "from_store");
  const lines = await linesOn(c, who, id);
  await levels(c, who, t.from_store, lines);
  const note = `Transfer ${t.number} called back`;
  await move(c, who, t.from_store, id, lines.map((l) => ({ item: l.item, variant: l.variant, qty: l.qty, reason: "transfer_in", cost: costOf(l.cost), ref: "transfer_back", note })));
  await closed(c, who, id, "cancelled");
}

export type Asking = { id?: string; for: string | null; from: string | null; lines: StockLine[]; note?: string | null };

// A branch asks another for stock. Nothing moves.
export async function askForStock(c: Db, who: Who, a: Asking): Promise<{ id: string; number: string }> {
  const id = a.id ?? crypto.randomUUID();
  if (!(await may(c, who, "stock.receive", "stock.adjust"))) refuse("forbidden");
  await twoBranches(c, who, a.for, a.from);
  if (!works(await branchesOf(c, who.employee), a.for as string)) refuse("other-branch");
  const lines = await counted(c, who, a.lines);
  const number = await numberOf(c, who, "request");
  await c.query(
    `insert into stock_requests (id, tenant_id, number, for_store, from_store, note, employee_id) values ($1, $2, $3, $4, $5, nullif(btrim(coalesce($6, '')), ''), $7)`,
    [id, who.tenant, number, a.for, a.from, a.note ?? null, who.employee],
  );
  await c.query(
    `insert into stock_request_lines (tenant_id, request_id, item_id, variant_id, qty)
       select $1, $2, l.item, l.variant, l.qty from jsonb_to_recordset($3::jsonb) as l(item uuid, variant uuid, qty int)`,
    [who.tenant, id, JSON.stringify(lines)],
  );
  return { id, number };
}

// Declined by the branch that was asked, or taken back by the one that asked.
export async function closeRequest(c: Db, who: Who, id: string, how: string, why: string | null): Promise<void> {
  if (how !== "declined" && how !== "cancelled") refuse("bad-answer");
  if (!(await may(c, who, ...(how === "cancelled" ? ["stock.adjust", "stock.receive"] : ["stock.adjust"])))) refuse("forbidden");
  const r = (await c.query(`select status, from_store, for_store from stock_requests where tenant_id = $1 and id = $2 and deleted_at is null for update`, [who.tenant, id])).rows[0];
  if (!r) refuse("unknown-request");
  if (!works(await branchesOf(c, who.employee), how === "declined" ? r.from_store : r.for_store)) refuse("other-branch");
  if (r.status !== "open") refuse("request-closed");
  await c.query(`update stock_requests set status = $2, answer = nullif(btrim(coalesce($3, '')), ''), closed_at = now(), closed_by = $4 where id = $1`, [id, how, why, who.employee]);
}
