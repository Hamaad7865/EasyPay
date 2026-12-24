// till-transfers.test.cjs — stock between branches, from a till (till-transfers.ts, which hello.ts answers a till with, and the rules in
// web/lib/stock-between.ts).
// What a till is told of the other branches (how many, never what it cost), and what it sends: a branch asks another,
// is answered with a transfer or declined, receives what was sent and says what did not arrive, and calls back what
// nobody received. Each is done once however often it is sent, someone who may not needs the word of someone who may,
// and only at a branch they work at.
// The example payloads are the files in fixtures/till-stock, which the tablet's own tests (TransferFormTest) compare
// with what it builds. Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/till-transfers.test.cjs
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { code } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra));
  if (!cond) failures++;
}
const id = () => crypto.randomUUID();
const swap = (v, map) => (Array.isArray(v) ? v.map((x) => swap(x, map))
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, map)]))
    : typeof v === 'string' && Object.prototype.hasOwnProperty.call(map, v) ? map[v] : v);
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'till-stock', name + '.json'), 'utf8'));

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  try {
    const tid = id(), them = id();
    await c.query(`insert into tenants (id, tenant_id, name, plan, business_type) values ($1,$1,'TT-Probe','premium','retail'), ($2,$2,'TT-Other','premium','retail')`, [tid, them]);
    const mkStore = async (t, name, code, phone = null) => (await one(`insert into stores (tenant_id, name, code, phone, created_at) values ($1,$2,$3,$4, clock_timestamp()) returning id`, [t, name, code, phone])).id;
    const main = await mkStore(tid, 'Main', 'TT1', '465 0001'), annex = await mkStore(tid, 'Annex', 'TT2', '465 0002'), third = await mkStore(tid, 'Third', 'TT3');
    const theirs = await mkStore(them, 'Theirs', 'TT4');
    const role = async (name, perms) => (await one(`insert into roles (tenant_id, name, permissions) values ($1,$2,$3::jsonb) returning id`, [tid, name, JSON.stringify(perms)])).id;
    const emp = async (name, r, stores = []) => {
      const e = (await one(`insert into employees (tenant_id, name, role_id) values ($1,$2,$3) returning id`, [tid, name, r])).id;
      for (const s of stores) await c.query(`insert into employee_stores (tenant_id, employee_id, store_id) values ($1,$2,$3)`, [tid, e, s]);
      return e;
    };
    const owner = await emp('Owner', await role('Owner', ['*']));
    const receives = await role('Receives', ['stock.receive']), moves = await role('Moves', ['stock.adjust']), sells = await role('Sells', ['sale.create']);
    const mainRec = await emp('Rita Main', receives, [main]), mainMgr = await emp('Max Main', moves, [main]), cashier = await emp('Cass', sells, [main]);
    const annexMgr = await emp('Ann Annex', moves, [annex]);
    await c.query(`select ensure_pos_basics($1)`, [tid]);

    const mug = (await one(`insert into items (tenant_id, name, price, cost, track_stock) values ($1,'Mug',10000,4000,true) returning id`, [tid])).id;
    const shoe = (await one(`insert into items (tenant_id, name, price, cost, track_stock) values ($1,'Shoe',90000,40000,true) returning id`, [tid])).id;
    const size = async (n) => (await one(`insert into item_variants (tenant_id, item_id, name, price, cost) values ($1,$2,$3,90000,40000) returning id`, [tid, shoe, n])).id;
    const s42 = await size('42 / Black'), s43 = await size('43 / Black'), gone = await size('44 / Black');
    const fee = (await one(`insert into items (tenant_id, name, price, track_stock) values ($1,'Bag fee',500,false) returning id`, [tid])).id;
    const put = (st, it, va, qty) => c.query(`select stock_move($1,$2,$3,$4,$5,'receive',4000,'delivery',$6,$7,null)`, [tid, st, it, va, qty, id(), owner]);
    await put(annex, mug, null, 10000); await put(annex, shoe, s42, 3000); await put(main, mug, null, 1000); await put(third, shoe, s42, 1000); await put(third, shoe, gone, 2000);
    await c.query(`update item_variants set deleted_at = now() where id = $1`, [gone]);
    const level = async (st, it, va = null) => (await one(`select qty from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3 and variant_id is not distinct from $4`, [tid, st, it, va]))?.qty ?? 0;

    // ---- as a till ----
    const api = code(c, { tenantId: tid, employeeId: owner, mode: 'retail' }, '../till-transfers.ts');
    const { sendTransfer } = code(c, { tenantId: tid, employeeId: owner, mode: 'retail' }, 'lib/stock-between.ts');
    const asTill = async (t, fn) => {
      await c.query('set local role app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [t]);
      try { return await fn(); } finally { await c.query('reset role'); await c.query(`select set_config('app.tenant_id', '', true)`); }
    };
    const push = async (type, payload, who = owner, opId = id()) => {
      const [r] = await asTill(tid, () => api.push(c, tid, owner, [{ op_id: opId, type, payload, employee_id: who }]));
      return { said: r.status + (r.code ? ':' + r.code : ''), data: r.data, op: opId };
    };
    const board = (st, t = tid) => asTill(t, () => api.transfersOf(c, st));
    const other = (st, it, t = tid) => asTill(t, async () => (await api.otherStock(c, st, it)).branches);
    const sum = (r) => r.said + ' ' + JSON.stringify(r.data);

    // ---- what the others hold ----
    let o = await other(main, shoe);
    check('O1 every other branch is there, in the company\'s order, and not this one', o.map((b) => b.name).join() === 'Annex,Third', JSON.stringify(o));
    check('O2 with how many of each size, and the number to ring', o[0].phone === '465 0002' && o[0].levels.length === 1 && o[0].levels[0].variant_id === s42 && o[0].levels[0].qty === 3000, JSON.stringify(o[0]));
    check('O3 a size that was removed is not offered', o[1].levels.length === 1 && o[1].levels[0].variant_id === s42, JSON.stringify(o[1]));
    check('O4 and nothing of what it cost', !/cost/.test(JSON.stringify(o)));
    o = await other(main, mug);
    check('O5 a product with no sizes is the line that names none; a branch with none of it has no line', o[0].levels[0].variant_id === null && o[0].levels[0].qty === 10000 && o[1].levels.length === 0, JSON.stringify(o));
    check('O6 another client is told nothing', (await other(theirs, mug, them)).length === 0 && (await board(main, them)).branches.length === 1);

    // ---- a branch asks, and is answered ----
    const map = { 'store-1': main, 'store-2': annex, 'item-1': mug, 'item-2': shoe, 'variant-1': s42 };
    const reqId = id();
    const ask = swap(fixture('transfer-ask').payload, { ...map, 'request-1': reqId });
    let r = await push('transfer.ask', ask, cashier);
    check('A1 a cashier may not ask another branch', r.said === 'rejected:forbidden', sum(r));
    r = await push('transfer.ask', { ...ask, approved_by: mainRec }, cashier);
    check('A2 with the word of someone who receives they may', r.said === 'applied' && r.data.number === 'R-0001', sum(r));
    check('A2 the paper names who asked, and the approval who said yes', (await one(`select employee_id from stock_requests where id = $1`, [reqId])).employee_id === cashier
      && (await one(`select approved_by from approvals where op_id = $1`, [r.op]))?.approved_by === mainRec);
    r = await push('transfer.ask', ask, mainRec);
    check('A3 sent again after a lost answer it is one request', r.said === 'applied' && r.data.already === true && (await one(`select count(*)::int as n from stock_requests where tenant_id = $1`, [tid])).n === 1, sum(r));
    check('A4 nothing moved', (await level(annex, mug)) === 10000 && (await level(main, mug)) === 1000);
    r = await push('transfer.ask', { ...ask, id: id(), store_id: annex, from_store_id: main }, mainRec);
    check('A5 nobody asks for a branch they do not work at', r.said === 'rejected:other-branch', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), from_store_id: main }, mainRec);
    check('A6 nor asks their own', r.said === 'rejected:same-branch', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), from_store_id: theirs }, mainRec);
    check('A7 nor another client\'s', r.said === 'rejected:unknown-store', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), lines: [] }, mainRec);
    check('A8 nor for nothing', r.said === 'rejected:no-lines', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), lines: [{ item_id: shoe, variant_id: '', qty: 1000 }] }, mainRec);
    check('A9 a product with sizes needs the size', r.said === 'rejected:pick-variant', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), lines: [{ item_id: fee, variant_id: '', qty: 1000 }] }, mainRec);
    check('A9 and one that is not counted cannot be asked for', r.said === 'rejected:not-counted', sum(r));
    r = await push('transfer.ask', { ...ask, id: id(), lines: [{ item_id: mug, variant_id: '', qty: 'many' }] }, mainRec);
    check('A9 a quantity that is no number is refused in words', r.said === 'rejected:bad-payload', sum(r));

    let b = await board(annex);
    check('B1 the branch that was asked sees it, with names and quantities', b.requests.length === 1 && b.requests[0].for_name === 'Main' && b.requests[0].by === 'Cass'
      && b.requests[0].lines.map((l) => `${l.name}/${l.variant}/${l.qty}`).join() === 'Mug/null/3000,Shoe/42 / Black/1000', JSON.stringify(b.requests));
    check('B2 a branch it has nothing to do with sees nothing', (await board(third)).requests.length === 0);
    check('B3 and every branch can be picked from', b.branches.map((x) => x.name).join() === 'Main,Annex,Third');

    const trId = id();
    const send = swap(fixture('transfer-send').payload, { ...map, 'store-1': annex, 'store-2': main, 'transfer-1': trId, 'request-1': reqId });
    r = await push('transfer.send', send, mainRec);
    check('S1 receiving is not sending', r.said === 'rejected:forbidden', sum(r));
    r = await push('transfer.send', send, mainMgr);
    check('S2 nor is one branch\'s manager another\'s', r.said === 'rejected:other-branch', sum(r));
    r = await push('transfer.send', { ...send, id: id(), lines: [{ item_id: mug, variant_id: '', qty: 999000 }] }, annexMgr);
    check('S3 more than is there is refused, in a code a till knows', r.said === 'rejected:not-enough-stock' && (await level(annex, mug)) === 10000, sum(r));
    r = await push('transfer.send', { ...send, id: id(), to_store_id: third }, annexMgr);
    check('S4 a request is answered to the branch that asked', r.said === 'rejected:request-other-branch', sum(r));
    r = await push('transfer.send', send, annexMgr);
    check('S5 sent: it is off the sender\'s shelf and on nobody\'s', r.said === 'applied' && r.data.number === 'T-0001' && (await level(annex, mug)) === 8000 && (await level(annex, shoe, s42)) === 2000 && (await level(main, mug)) === 1000, sum(r));
    r = await push('transfer.send', send, annexMgr);
    check('S6 sent again it left once', r.said === 'applied' && r.data.already === true && (await level(annex, mug)) === 8000, sum(r));
    r = await push('transfer.send', { ...send, id: id() }, annexMgr);
    check('S7 and the request is answered once', r.said === 'rejected:request-closed', sum(r));
    b = await board(main);
    const t = b.transfers[0];
    check('S8 the branch that waits for it sees it on its way', b.transfers.length === 1 && t.status === 'sent' && t.from_name === 'Annex' && t.lines.length === 2 && t.lines.every((l) => l.received === null) && b.requests[0].transfer_id === trId, JSON.stringify(b));
    check('S9 and no cost of it', !/cost/.test(JSON.stringify(b)));

    // ---- received, with half of a mug missing ----
    const lineOf = (n) => t.lines.find((l) => l.name === n).id;
    const rec = swap(fixture('transfer-receive').payload, { 'transfer-1': trId, 'line-1': lineOf('Mug'), 'line-2': lineOf('Shoe') });
    r = await push('transfer.receive', rec, cashier);
    check('R1 a cashier may not receive', r.said === 'rejected:forbidden', sum(r));
    r = await push('transfer.receive', rec, annexMgr);
    check('R2 nor the branch that sent it', r.said === 'rejected:other-branch', sum(r));
    r = await push('transfer.receive', { ...rec, lines: [{ line_id: lineOf('Mug'), qty: 9000 }] }, mainRec);
    check('R3 nor more than was sent', r.said === 'rejected:bad-quantity', sum(r));
    r = await push('transfer.receive', { ...rec, approved_by: mainMgr }, cashier);
    check('R4 received with a manager\'s word: the shelf has what arrived', r.said === 'applied' && r.data.short === 1 && (await level(main, mug)) === 2500 && (await level(main, shoe, s42)) === 1000, sum(r));
    const lost = await one(`select qty, employee_id from stock_movements where tenant_id = $1 and ref_id = $2 and reason = 'lost'`, [tid, trId]);
    check('R5 what did not arrive is written off, under who counted it', lost?.qty === -500 && lost.employee_id === cashier, JSON.stringify(lost));
    r = await push('transfer.receive', rec, mainRec);
    check('R6 received again it arrived once', r.said === 'applied' && r.data.already === true && (await level(main, mug)) === 2500, sum(r));
    r = await push('transfer.cancel', { id: trId }, annexMgr);
    check('R7 and is too late to call back', r.said === 'rejected:not-on-its-way', sum(r));
    b = await board(annex);
    check('R8 the sender sees what arrived', b.transfers[0].status === 'received' && b.transfers[0].lines.find((l) => l.name === 'Mug').received === 1500);

    // ---- called back, declined, taken back ----
    const t2 = id();
    await push('transfer.send', { id: t2, store_id: annex, to_store_id: third, request_id: '', note: '', lines: [{ item_id: mug, variant_id: '', qty: 3000 }] }, annexMgr);
    const cancel = swap(fixture('transfer-cancel').payload, { 'transfer-1': t2 });
    r = await push('transfer.cancel', cancel, mainMgr);
    check('C1 only the sender calls a transfer back', r.said === 'rejected:other-branch', sum(r));
    r = await push('transfer.cancel', cancel, annexMgr);
    check('C2 called back it is on its shelf again', r.said === 'applied' && (await level(annex, mug)) === 8000, sum(r));
    r = await push('transfer.cancel', cancel, annexMgr);
    check('C3 once', r.said === 'applied' && r.data.already === true && (await level(annex, mug)) === 8000, sum(r));
    r = await push('transfer.receive', { id: t2, lines: [] }, owner);
    check('C4 and cannot be received', r.said === 'rejected:not-on-its-way', sum(r));

    const r2 = id(), r3 = id();
    await push('transfer.ask', { ...ask, id: r2 }, mainRec); await push('transfer.ask', { ...ask, id: r3 }, mainRec);
    const no = swap(fixture('transfer-ask-close').payload, { 'request-1': r2 });
    r = await push('transfer.ask_close', no, mainMgr);
    check('D1 the branch that asked cannot decline for the other', r.said === 'rejected:other-branch', sum(r));
    r = await push('transfer.ask_close', no, annexMgr);
    check('D2 declined, with why', r.said === 'applied' && (await board(main)).requests.find((x) => x.id === r2).answer === 'We need it ourselves', sum(r));
    r = await push('transfer.ask_close', { id: r3, how: 'cancelled', why: '' }, mainRec);
    check('D3 and one is taken back by who asked', r.said === 'applied' && (await board(annex)).requests.find((x) => x.id === r3).status === 'cancelled', sum(r));
    r = await push('transfer.ask_close', { id: r3, how: 'declined', why: '' }, annexMgr);
    check('D4 after which there is nothing to answer', r.said === 'rejected:request-closed', sum(r));
    r = await push('transfer.ask_close', { id: r3, how: 'sent', why: '' }, annexMgr);
    check('D5 a till says no other answer', r.said === 'rejected:bad-payload', sum(r));

    // ---- an old paper goes from the list; one on its way does not ----
    await c.query(`alter table stock_transfers disable trigger trg_no_update`);
    await c.query(`update stock_transfers set created_at = now() - interval '40 days', closed_at = case when status = 'sent' then null else now() - interval '30 days' end where tenant_id = $1`, [tid]);
    await c.query(`alter table stock_transfers enable trigger trg_no_update`);
    check('L1 what was closed a month ago is not listed', (await board(annex)).transfers.length === 0);
    const t3 = id();
    await push('transfer.send', { id: t3, store_id: annex, to_store_id: third, note: '', lines: [{ item_id: mug, variant_id: '', qty: 1000 }] }, annexMgr);
    await c.query(`alter table stock_transfers disable trigger trg_no_update`);
    await c.query(`update stock_transfers set created_at = now() - interval '40 days' where id = $1`, [t3]);
    await c.query(`alter table stock_transfers enable trigger trg_no_update`);
    check('L2 what is still on its way is, however old', (await board(third)).transfers.map((x) => x.id).join() === t3);

    // the back office does these with the same rules
    const viaPage = (await asTill(tid, () => sendTransfer(c, { tenant: tid, employee: annexMgr }, { from: annex, to: main, lines: [{ item: mug, variant: null, qty: 1000 }] }))).id;
    check('P1 a transfer made in the back office is received on the till', (await push('transfer.receive', { id: viaPage, lines: [] }, mainRec)).said === 'applied' && (await level(main, mug)) === 3500);

    // ---- in one batch with what sync_push does ----
    const t4 = id(), who = id(), again = id();
    const op = (type, payload, opId = id()) => ({ op_id: opId, type, payload, employee_id: annexMgr });
    const one4 = { id: t4, store_id: annex, to_store_id: main, note: '', lines: [{ item_id: mug, variant_id: '', qty: 1000 }] };
    const batch = [op('customer.upsert', { id: who, name: 'Mia' }), op('transfer.send', one4, again), op('nothing.known', {}), op('transfer.send', one4, again), op('transfer.cancel', { id: t4 })];
    let out = await asTill(tid, () => api.push(c, tid, owner, batch));
    check('M1 each is answered in its place, whichever way it goes', out.map((x) => x.status + (x.code ? ':' + x.code : '')).join() === 'applied,applied,rejected:unknown-op,applied,applied'
      && out.every((x, n) => x.op_id === batch[n].op_id) && out[3].replayed === true, JSON.stringify(out));
    check('M2 and all of it was done', (await one(`select count(*)::int as n from customers where id = $1`, [who])).n === 1 && (await one(`select status from stock_transfers where id = $1`, [t4])).status === 'cancelled');
    // what goes through the database alone is not touched on the way
    const asked = [];
    const spy = { query: (sql, params) => { asked.push(sql); return c.query(sql, params); } };
    await asTill(tid, () => api.push(spy, tid, owner, [op('nothing.known', {}), op('nothing.known', {})]));
    check('M3 a batch with no transfer in it goes to sync_push whole', asked.length === 1 && asked[0].includes('sync_push'), JSON.stringify(asked));
    // the database is busy at a transfer: it and all that follows wait, and what went before stands
    const busy = { query: (sql, params) => (sql.includes('stock_level_for') ? c.query(`do $x$ begin raise exception 'busy' using errcode = '55P03'; end $x$`) : c.query(sql, params)) };
    const t5 = id(), late = [op('customer.upsert', { id: id(), name: 'Leo' }), op('transfer.send', { ...one4, id: t5 }), op('customer.upsert', { id: id(), name: 'Zoe' })];
    out = await asTill(tid, () => api.push(busy, tid, owner, late));
    check('M4 a busy database: what follows is sent again, in its order', out.map((x) => x.status).join() === 'applied,retry,retry' && out.every((x, n) => x.op_id === late[n].op_id), JSON.stringify(out));
    out = await asTill(tid, () => api.push(c, tid, owner, late));
    check('M4 and then it is done once', out.map((x) => x.status + !!x.replayed).join() === 'appliedtrue,appliedfalse,appliedfalse', JSON.stringify(out));
    // a connection that is cut is no answer: the push fails whole, and nothing says rejected
    const cut = { query: (sql, params) => (sql.includes('stock_move(') ? Promise.reject(Object.assign(new Error('Connection terminated unexpectedly'), { code: 'EPIPE' })) : c.query(sql, params)) };
    await c.query('savepoint cut');
    const fell = await asTill(tid, () => api.push(cut, tid, owner, [op('transfer.send', { ...one4, id: id() })])).then(() => 'answered', (e) => e.message);
    await c.query('rollback to savepoint cut');
    check('M5 a cut connection is not an answer to the till', fell === 'Connection terminated unexpectedly', fell);
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
