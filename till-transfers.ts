import { askForStock, cancelTransfer, closeRequest, type Db, may, receiveTransfer, Refusal, sendTransfer, type Who } from "./web/lib/stock-between";

// Stock between branches, from a till: what it sends (transfer.send, transfer.receive, transfer.cancel, transfer.ask
// and transfer.ask_close, in POST /sync/push) and what it reads (GET /stock/branches, GET /transfers). The rules are the
// back office's own, in web/lib/stock-between.ts; here is how a till's change reaches them.
//
// Every other change a till sends goes to sync_push, in the database, and a batch with no transfer in it goes there
// whole. These five are answered the way sync_push answers: each once however often it is sent, each in a savepoint of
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
};
const isTransfer = (op: unknown): op is Json => Object.hasOwn(DOES, String(object(op).type));

// The refusals a till has words for. Anything else it is told as "error".
const KNOWN = new Set([
  "bad-payload", "bad-employee", "forbidden", "unknown-store", "same-branch", "other-branch", "no-lines", "bad-quantity", "not-enough-stock",
  "unknown-item", "unknown-line", "not-counted", "pick-variant", "unknown-transfer", "not-on-its-way", "unknown-request", "request-closed", "request-other-branch",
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

async function transfer(c: Db, tenant: string, login: string, op: Json): Promise<Answer> {
  const opId = typeof op.op_id === "string" && UUID.test(op.op_id) ? op.op_id.toLowerCase() : null;
  if (!opId) return { op_id: op.op_id ?? null, status: "rejected", code: "bad-op-id" };
  const was = await stored(c, opId);
  if (was) return was;
  const type = String(op.type);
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
    if (/^(40|53)/.test(state) || state === "55P03" || state === "57014") return later(op);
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

// What a till pushed, one answer for each in its order. `login` is who the till is signed in as.
export async function push(c: Db, tenant: string, login: string, ops: unknown[]): Promise<unknown> {
  const others = async (some: unknown[]): Promise<Answer[]> => (await c.query(`select sync_push($1::uuid, $2::jsonb) as r`, [login, JSON.stringify(some)])).rows[0].r;
  if (!ops.some(isTransfer)) return others(ops);
  // sync_push refuses the batch of a login that is not there any more; given nothing to do, that is all it does
  if (isTransfer(ops[0])) await others([]);
  const out: Answer[] = [];
  while (out.length < ops.length) {
    const from = out.length;
    const op = ops[from];
    if (isTransfer(op)) out.push(await transfer(c, tenant, login, op));
    else {
      const next = ops.findIndex((x, n) => n > from && isTransfer(x));
      out.push(...(await others(ops.slice(from, next < 0 ? ops.length : next))));
    }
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
