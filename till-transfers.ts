import { askForStock, cancelTransfer, closeRequest, type Db, may, receiveTransfer, Refusal, sendTransfer, type Who } from "./web/lib/stock-between";
import { nameNote } from "./web/lib/credit-notes";
import { givesMoney, printGift, settleGifts, showGift, tookGift, withWindowOpen } from "./web/lib/gift-receipts";

// What a till sends whose rules are in TypeScript: stock between branches, a shop's gift receipts (at the end),
// and the name on a credit note.
//
// Stock between branches, from a till: what it sends (transfer.send, transfer.receive, transfer.cancel, transfer.ask
// and transfer.ask_close, in POST /sync/push) and what it reads (GET /stock/branches, GET /transfers). The rules are the
// back office's own, in web/lib/stock-between.ts; here is how a till's change reaches them.
//
// Every other change a till sends goes to sync_push, in the database, and a batch with no transfer in it goes there
// whole. These are answered the way sync_push answers: each once however often it is sent, each in a savepoint of
// its own so that one refused leaves the others, with the same codes in the same envelope.

type Json = Record<string, unknown>;
type Answer = Json & { status: string };

const refuse = (code: string): never => {
  throw new Refusal(code);
};
const object = (v: unknown): Json => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// An id in what a till sent, null when it is not there; one that is no id is refused.
function idIn(v: unknown, code = "bad-payload"): string | null {
  if (v === null || v === undefined) return null;
  return typeof v === "string" && UUID.test(v) ? v.toLowerCase() : refuse(code);
}
const needed = (v: unknown): string => idIn(v) ?? refuse("bad-payload");
const orNone = (v: unknown, code?: string): string | null => (v === "" ? null : idIn(v, code));
// A quantity in thousandths, null when it is not there.
function qtyIn(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "string" && /^[+-]?\d+$/.test(v.trim()) ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= 2_147_483_647 ? n : refuse("bad-payload");
}
// A day (yyyy-mm-dd) and a moment, null when they are not there.
const dayIn = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + "T00:00:00Z") : null;
  return d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? (v as string) : refuse("bad-payload");
};
const timeIn = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? refuse("bad-payload") : new Date(t).toISOString();
};
const said = (v: unknown): string | null => (v === null || v === undefined ? null : Array.from(String(v)).slice(0, 200).join(""));
const rowsIn = (v: unknown): Json[] => (Array.isArray(v) ? v.map(object) : refuse("bad-payload"));
const stockIn = (v: unknown) => rowsIn(v).map((x) => ({ item: idIn(x.item_id) as string, variant: orNone(x.variant_id), qty: qtyIn(x.qty) as number }));

// Two of one paper wait their turn here, so the second sees what the first did.
const inTurn = (c: Db, id: string) => c.query(`select pg_advisory_xact_lock(hashtextextended($1::uuid::text, 0))`, [id]);
const paper = async (c: Db, who: Who, table: "stock_transfers" | "stock_requests", id: string): Promise<{ number: string; status: string } | undefined> =>
  (await c.query(`select number, status from ${table} where tenant_id = $1 and id = $2`, [who.tenant, id])).rows[0];

// Each says yes or no before it says that a thing was done already: who may not is told nothing of the paper.
const DOES: Record<string, (c: Db, who: Who, p: Json) => Promise<Json>> = {
  "transfer.send": async (c, who, p) => {
    const id = needed(p.id), from = needed(p.store_id), to = needed(p.to_store_id), request = orNone(p.request_id);
    if (!(await may(c, who, "stock.adjust"))) refuse("forbidden");
    await inTurn(c, id);
    const was = await paper(c, who, "stock_transfers", id);
    if (was) return { id, number: was.number, already: true };
    return { ...(await sendTransfer(c, who, { id, from, to, lines: stockIn(p.lines), note: said(p.note), request })), already: false };
  },
  "transfer.receive": async (c, who, p) => {
    const id = needed(p.id);
    const got = rowsIn(p.lines === undefined ? [] : p.lines).map((x) => ({ line: idIn(x.line_id), qty: qtyIn(x.qty) }));
    if (!(await may(c, who, "stock.receive", "stock.adjust"))) refuse("forbidden");
    await inTurn(c, id);
    if ((await paper(c, who, "stock_transfers", id))?.status === "received") return { id, already: true };
    return { id, short: await receiveTransfer(c, who, id, got), already: false };
  },
  "transfer.cancel": async (c, who, p) => {
    const id = needed(p.id);
    if (!(await may(c, who, "stock.adjust"))) refuse("forbidden");
    await inTurn(c, id);
    if ((await paper(c, who, "stock_transfers", id))?.status === "cancelled") return { id, already: true };
    await cancelTransfer(c, who, id);
    return { id, already: false };
  },
  "transfer.ask": async (c, who, p) => {
    const id = needed(p.id), store = needed(p.store_id), from = needed(p.from_store_id);
    if (!(await may(c, who, "stock.receive", "stock.adjust"))) refuse("forbidden");
    await inTurn(c, id);
    const was = await paper(c, who, "stock_requests", id);
    if (was) return { id, number: was.number, already: true };
    return { ...(await askForStock(c, who, { id, for: store, from, lines: stockIn(p.lines), note: said(p.note) })), already: false };
  },
  "transfer.ask_close": async (c, who, p) => {
    const id = needed(p.id);
    const how = p.how === "declined" || p.how === "cancelled" ? p.how : refuse("bad-payload");
    if (!(await may(c, who, ...(how === "cancelled" ? ["stock.adjust", "stock.receive"] : ["stock.adjust"])))) refuse("forbidden");
    await inTurn(c, id);
    if ((await paper(c, who, "stock_requests", id))?.status === how) return { id, already: true };
    await closeRequest(c, who, id, how, said(p.why));
    return { id, already: false };
  },
  // a gift receipt was printed (0167)
  "gift.print": async (c, who, p) =>
    printGift(c, who, {
      id: needed(p.id), code: String(p.code ?? ""), receipt: needed(p.receipt_id), store: needed(p.store_id), device: needed(p.device_id),
      validTo: dayIn(p.valid_to) ?? refuse("bad-payload"), printedAt: timeIn(p.printed_at),
      lines: p.lines === undefined || p.lines === null ? null : rowsIn(p.lines).map((x) => ({ line: needed(x.ticket_line_id), qty: qtyIn(x.qty) ?? 0 })),
    }),
  // a credit note that names nobody is given its customer's name. It changes nothing of what the note is worth, so no
  // right is asked; taking a name off one, or changing it, is the back office's.
  "note.name": async (c, who, p) => {
    const id = needed(p.id), customer = needed(p.customer_id);
    await nameNote(c, who, id, customer);
    return { id };
  },
};
const isOurs = (op: unknown): op is Json => Object.hasOwn(DOES, String(object(op).type));
// of these, what was rung up while the business was being set up, as sync_push has its own list (fixtures/go-live/rung-up.json)
export const RUNG_UP = new Set(["gift.print", "note.name"]);

// The refusals a till has words for. Anything else it is told as "error".
const KNOWN = new Set([
  "bad-payload", "bad-employee", "forbidden", "unknown-store", "same-branch", "other-branch", "no-lines", "bad-quantity", "not-enough-stock",
  "unknown-item", "unknown-line", "not-counted", "pick-variant", "unknown-transfer", "not-on-its-way", "unknown-request", "request-closed", "request-other-branch",
  "bad-device", "bad-receipt", "bad-line", "refund-policy",
  "bad-note", "note-named", "bad-customer",
]);

// Who did it and who approved it, as sync_push takes a till's word for both: only from a login that may set up tills,
// who vouches for its staff. From any other the change is the login's own, and an approval it names is dropped.
async function whoDid(c: Db, tenant: string, login: string, op: Json, p: Json): Promise<Who> {
  if (op.employee_id == null && p.approved_by == null) return { tenant, employee: login, word: null };
  if (!(await c.query(`select has_perm($1, 'settings.device') as ok`, [login])).rows[0].ok) return { tenant, employee: login, word: null };
  const employee = idIn(op.employee_id, "bad-employee"), word = orNone(p.approved_by, "bad-employee");
  // switched off or removed since is fine: it happened. Somebody who was never the account's is not
  for (const id of [employee, word]) {
    if (id && !(await c.query(`select 1 from employees where id = $1 and tenant_id = $2`, [id, tenant])).rows.length) refuse("bad-employee");
  }
  return { tenant, employee: employee ?? login, word };
}

const stored = async (c: Db, opId: string): Promise<Answer | null> => {
  const was = (await c.query(`select result from sync_ops_applied where op_id = $1`, [opId])).rows[0];
  return was ? { ...was.result, replayed: true } : null;
};
const keep = (c: Db, tenant: string, opId: string, type: string, a: Answer) =>
  c.query(`insert into sync_ops_applied (op_id, tenant_id, type, result) values ($1, $2, $3, $4::jsonb)`, [opId, tenant, type, JSON.stringify(a)]);
const later = (op: unknown): Answer => ({ op_id: object(op).op_id ?? null, status: "retry", code: "transient" });

// A change rung up before the business went live, sent by a till that was off at Go live (0157): answered, so it leaves
// the till's queue, and not taken. When it was made is the till's clock, put right by how far off that clock was as it
// sent it. sync_push does the same with its own.
async function beforeLive(c: Db, tenant: string, op: Json): Promise<boolean> {
  const at = Number(op.at ?? NaN), sent = Number(op.sent ?? NaN);
  if (!RUNG_UP.has(String(op.type)) || !Number.isFinite(at)) return false;
  const live = (await c.query(`select data->>'live' as live, extract(epoch from clock_timestamp())::float8 * 1000 as now from pos_settings where tenant_id = $1 and data->>'live' ~ '^[0-9]{1,15}$'`, [tenant])).rows[0];
  return live !== undefined && at + (Number.isFinite(sent) ? live.now - sent : 0) < Number(live.live);
}

// the database is busy, or gave up waiting for another till: worth sending again
const busy = (state: string) => /^(40|53)/.test(state) || state === "55P03" || state === "57014";

async function ours(c: Db, tenant: string, login: string, op: Json): Promise<Answer> {
  const opId = typeof op.op_id === "string" && UUID.test(op.op_id) ? op.op_id.toLowerCase() : null;
  if (!opId) return { op_id: op.op_id ?? null, status: "rejected", code: "bad-op-id" };
  const was = await stored(c, opId);
  if (was) return was;
  const type = String(op.type);
  if (await beforeLive(c, tenant, op)) {
    const answer: Answer = { op_id: opId, status: "applied", data: { dropped: "before-go-live" } };
    await keep(c, tenant, opId, type, { ...answer, dropped_op: op });
    return answer;
  }
  await c.query("savepoint op");
  try {
    const p = object(op.payload);
    const who = await whoDid(c, tenant, login, op, p);
    const answer: Answer = { op_id: opId, status: "applied", data: await DOES[type](c, who, p) };
    await keep(c, tenant, opId, type, answer);
    if (who.word) {
      await c.query(`insert into approvals (tenant_id, op_id, op_type, employee_id, approved_by) values ($1, $2, $3, $4, $5)`, [tenant, opId, type, who.employee, who.word]);
    }
    await c.query("release savepoint op");
    return answer;
  } catch (e) {
    const sql = e as { code?: string; severity?: string; message?: string };
    // Refused by a rule, or by the database. Anything else (the connection cut, a mistake in this file) is not an
    // answer to the till: the whole push fails, nothing of it is kept, and the till sends it again.
    if (!(e instanceof Refusal) && sql.severity !== "ERROR") throw e;
    await c.query("rollback to savepoint op");
    const state = e instanceof Refusal ? "" : (sql.code ?? "");
    if (busy(state)) return later(op);
    let code = "conflict";
    if (state === "23505") {
      const first = await stored(c, opId);
      if (first) return first;
    } else {
      // which product is short is on the end of it, and a till is answered with a code
      code = (sql.message ?? "").replace(/^(not-enough-stock):.*$/, "$1");
      if (!KNOWN.has(code)) {
        console.error(`push of ${type} ${opId}, unexpected:`, sql.message);
        code = "error";
      }
    }
    const answer: Answer = { op_id: opId, status: "rejected", code };
    await keep(c, tenant, opId, type, answer);
    return answer;
  }
}

type Others = (some: unknown[]) => Promise<Answer[]>;
const given = (op: unknown): Json => object(object(op).payload);
const onGift = (op: unknown): op is Json => object(op).type === "refund.create" && given(op).gift !== null && typeof given(op).gift === "object" && !Array.isArray(given(op).gift);
const uuid = (v: unknown): string | null => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null);

// Goods brought back on a gift receipt (0167). The refund is stored by sync_push as any other; here is what the slip
// adds: no money back, its own last day in place of the shop's days to return, and what came back written on it.
async function giftRefund(c: Db, tenant: string, op: Json, others: Others): Promise<Answer> {
  const opId = uuid(op.op_id);
  const p = given(op), gift = object(p.gift), sale = uuid(p.refund_of);
  // what sync_push refuses by itself, and what it answered before
  if (!opId || !sale || (await stored(c, opId))) return (await others([op]))[0];
  const pays = Array.isArray(p.payments) ? p.payments.map((x) => uuid(object(x).payment_type_id)).filter((x) => x !== null) : [];
  if (await givesMoney(c, tenant, pays)) {
    const answer: Answer = { op_id: opId, status: "rejected", code: "refund-policy" };
    await keep(c, tenant, opId, "refund.create", answer);
    return answer;
  }
  const named = Array.isArray(p.lines) ? p.lines.map(object) : null;
  const byReceiptLine = named?.some((x) => x.receipt_line_id != null)
    ? new Map((await c.query(`select id, ticket_line_id from receipt_lines where tenant_id = $1 and receipt_id = $2`, [tenant, sale])).rows.map((r) => [r.id, r.ticket_line_id]))
    : null;
  const at = typeof p.device_time === "string" && !Number.isNaN(Date.parse(p.device_time)) ? new Date(p.device_time).toISOString() : null;
  const shown = await showGift(c, tenant, uuid(gift.id), {
    sale, store: uuid(p.store_id), at,
    lines: named && named.map((x) => ({ line: uuid(x.ticket_line_id) ?? byReceiptLine?.get(uuid(x.receipt_line_id)) ?? null, qty: Number(x.qty ?? 0) })),
  });
  const store = async () => (await others([op]))[0];
  const answer = shown.opens ? await withWindowOpen(c, tenant, sale, store) : await store();
  const refund = uuid(object(answer.data).receipt_id);
  if (answer.status !== "applied" || !refund) return answer;
  await tookGift(c, tenant, shown, typeof gift.code === "string" ? gift.code : null, refund, sale);
  return shown.why ? { ...answer, data: { ...object(answer.data), needs_review: true } } : answer;
}

// What a till pushed, one answer for each in its order. `login` is who the till is signed in as.
export async function push(c: Db, tenant: string, login: string, ops: unknown[]): Promise<unknown> {
  const others: Others = async (some) => (await c.query(`select sync_push($1::uuid, $2::jsonb) as r`, [login, JSON.stringify(some)])).rows[0].r;
  // goods that came back, with a slip shown or not, are on none of the sale's slips any more
  const settle = async (done: unknown[], said: Answer[]) => {
    const sales = new Set<string>();
    done.forEach((op, n) => {
      const sale = object(op).type === "refund.create" && said[n]?.status === "applied" && !said[n].replayed ? uuid(given(op).refund_of) : null;
      if (sale) sales.add(sale);
    });
    for (const sale of sales) await settleGifts(c, tenant, sale);
  };
  // The customer has the goods by now, so a slip that can't be read for some reason must not keep the refund out.
  const onSlip = async (op: Json): Promise<Answer> => {
    await c.query("savepoint slip");
    try {
      const answer = await giftRefund(c, tenant, op, others);
      await c.query("release savepoint slip");
      return answer;
    } catch (e) {
      const sql = e as { code?: string; severity?: string; message?: string };
      if (sql.severity !== "ERROR") throw e;
      await c.query("rollback to savepoint slip");
      if (busy(sql.code ?? "")) return later(op);
      console.error(`gift receipt of refund ${String(op.op_id)}, unexpected:`, sql.message);
      return (await others([op]))[0];
    }
  };
  const apart = (op: unknown) => isOurs(op) || onGift(op);
  // sync_push refuses the batch of a login that is not there any more; given nothing to do, that is all it does
  if (apart(ops[0])) await others([]);
  const out: Answer[] = [];
  while (out.length < ops.length) {
    const from = out.length;
    const op = ops[from];
    const next = ops.findIndex((x, n) => n > from && apart(x));
    const some = apart(op) ? [op] : ops.slice(from, next < 0 ? ops.length : next);
    const answers = isOurs(op) ? [await ours(c, tenant, login, op)] : onGift(op) ? [await onSlip(op)] : await others(some);
    await settle(some, answers);
    out.push(...answers);
    // the database is busy: what follows waits for it, so that nothing is done out of its order
    if (out[out.length - 1].status === "retry") return [...out, ...ops.slice(out.length).map(later)];
  }
  return out;
}

// What each other branch holds of a product, one line for each of its variants: how many, never what it cost.
export async function otherStock(c: Db, store: string, item: string): Promise<Json> {
  const r = await c.query(
    `select s.id, s.name, s.address, s.phone,
            (select coalesce(json_agg(json_build_object('variant_id', b.variant_id, 'qty', b.qty) order by b.variant_id nulls first), '[]'::json)
               from branch_stock(array[$2::uuid]) b left join item_variants v on v.tenant_id = s.tenant_id and v.id = b.variant_id
              where b.store_id = s.id and b.qty <> 0 and v.deleted_at is null) as levels
       from stores s where s.tenant_id = current_tenant_id() and s.deleted_at is null and s.id <> $1 order by s.created_at, s.id`,
    [store, item],
  );
  return { branches: r.rows };
}

// The lines of each paper, named, in the order they are read out.
const LINES = (table: string, paper: string, more = "") => `(
      select coalesce(json_agg(json_build_object('id', l.id, 'item_id', l.item_id, 'variant_id', l.variant_id, 'name', i.name, 'variant', v.name, 'qty', l.qty${more})
                               order by lower(i.name), v.name, l.id), '[]'::json)
        from ${table} l join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
        left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
       where l.tenant_id = t.tenant_id and l.${paper} = t.id) as lines`;

// The transfers and the requests a branch is one end of, with their lines, and the branches there are to pick from:
// all that wait, and what was closed in the last two weeks. Times are as the database writes them in JSON.
export async function transfersOf(c: Db, store: string): Promise<Json> {
  const branches = await c.query(`select id, name, address, phone from stores where tenant_id = current_tenant_id() and deleted_at is null order by created_at, id`);
  const transfers = await c.query(
    `select t.id, t.number, t.status, t.from_store, t.to_store, f.name as from_name, o.name as to_name, t.note, to_jsonb(t.created_at) as at, e.name as by,
            to_jsonb(t.closed_at) as closed_at, ${LINES("stock_transfer_lines", "transfer_id", ", 'received', l.received_qty")}
       from (select * from stock_transfers
              where tenant_id = current_tenant_id() and deleted_at is null and (from_store = $1 or to_store = $1)
                and (status = 'sent' or coalesce(closed_at, created_at) > now() - interval '14 days')
              order by (status = 'sent') desc, created_at desc limit 200) t
       join stores f on f.tenant_id = t.tenant_id and f.id = t.from_store
       join stores o on o.tenant_id = t.tenant_id and o.id = t.to_store
       left join employees e on e.tenant_id = t.tenant_id and e.id = t.employee_id
      order by t.created_at desc, t.id`,
    [store],
  );
  const requests = await c.query(
    `select t.id, t.number, t.status, t.for_store, t.from_store, f.name as for_name, o.name as from_name, t.note, t.answer, to_jsonb(t.created_at) as at, e.name as by,
            t.transfer_id, to_jsonb(t.closed_at) as closed_at, ${LINES("stock_request_lines", "request_id")}
       from (select * from stock_requests
              where tenant_id = current_tenant_id() and deleted_at is null and (from_store = $1 or for_store = $1)
                and (status = 'open' or closed_at > now() - interval '14 days')
              order by (status = 'open') desc, created_at desc limit 200) t
       join stores f on f.tenant_id = t.tenant_id and f.id = t.for_store
       join stores o on o.tenant_id = t.tenant_id and o.id = t.from_store
       left join employees e on e.tenant_id = t.tenant_id and e.id = t.employee_id
      order by t.created_at desc, t.id`,
    [store],
  );
  return { branches: branches.rows, transfers: transfers.rows, requests: requests.rows };
}
