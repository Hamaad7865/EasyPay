// gift-receipts.test.cjs — migration 0167: a shop's gift receipts, as a till
// sends them (till-transfers.ts) and gets them back, and the back office cancels
// them. The rules are web/lib/gift-receipts.ts.
//   - a slip is kept with what is on it, for a sale that is there and no more
//     of a line than was sold
//   - up to its date whoever is at the till exchanges alone, past the
//     ordinary window too; after it the right to refund is needed
//   - no money back on one, also where the shop refunds
//   - what came back is written on it; all of it back, and it is used up
//   - a cancelled one, one used up and one nobody knows: stored and flagged
//   - the pull sends them; deleting all transactions takes them
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/gift-receipts.test.cjs
const crypto = require('crypto');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { code } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}
const op = (type, payload, employee) => ({ op_id: crypto.randomUUID(), type, payload, ...(employee ? { employee_id: employee } : {}) });
let made = 0;
const lineId = () => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`;

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  const id = () => crypto.randomUUID();
  try {
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-gr@example.com')`, [admin]);
    const made1 = (await one(`select platform.create_tenant_of_type($1,'Gift Test','Main','GR1','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const tid = made1.tenant_id, store = made1.store_id, owner = made1.employee_id;

    async function asApp(fn) {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      try { return await fn(); } finally { await c.query('RESET ROLE'); }
    }
    const who = { tenant: tid, employee: owner };
    const ctx = { tenantId: tid, employeeId: owner, mode: 'retail' };
    const till = code(c, ctx, '../till-transfers.ts'), gifts = code(c, ctx, 'lib/gift-receipts.ts');
    const push = (ops, as = owner) => asApp(() => till.push(c, tid, as, ops));
    const pull = (cursor, limit) => asApp(async () => gifts.pullGifts(c, (await c.query('select sync_pull($1, $2, $3) as r', [store, cursor, limit])).rows[0].r, cursor, limit));
    // the back office cancels one: what was refused, or null
    const cancel = (g, reason) => asApp(() => gifts.voidGift(c, who, g, reason).then(() => null, (e) => e.message));
    const tag = (o) => o.status + (o.code ? ':' + o.code : '') + (o.replayed ? ':replayed' : '');
    const tags = (out) => out.map(tag).join(' ');

    const dev = (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,'T1','T1') returning id`, [tid, store])).id;
    const cash = (await one(`select id from payment_types where tenant_id = $1 and name = 'Cash'`, [tid])).id;
    const vat = (await one(`select id from taxes where tenant_id = $1 and name = 'VAT'`, [tid])).id;
    // someone at the till who may sell and take payment, and nothing else
    const role = (await one(`insert into roles (tenant_id, name, permissions) values ($1,'Till only','["sale.create","payment.take"]'::jsonb) returning id`, [tid])).id;
    const cara = (await one(`insert into employees (tenant_id, name, role_id) values ($1,'Cara',$2) returning id`, [tid, role])).id;
    const customer = (await one(`insert into customers (tenant_id, name, phone) values ($1,'Anjali','5555 1234') returning id`, [tid])).id;
    const item = async (name, price) => {
      const it = (await one(`insert into items (tenant_id, name, price, cost, track_stock) values ($1,$2,$3,1000,true) returning id`, [tid, name, price])).id;
      await c.query(`insert into item_taxes (tenant_id, item_id, tax_id) values ($1,$2,$3)`, [tid, it, vat]);
      await c.query(`select stock_move($1,$2,$3,null,20000,'receive',1000,'delivery',$4,$5,null)`, [tid, store, it, id(), owner]);
      return it;
    };
    const dress = await item('Dress', 59000);
    const mug = await item('Mug', 11500);
    const reviews = async (rc) => (await c.query(`select reason from receipt_reviews where receipt_id = $1 order by 1`, [rc])).rows.map((x) => x.reason).join();
    const detail = async (rc, reason) => (await one(`select detail from receipt_reviews where receipt_id = $1 and reason = $2`, [rc, reason]))?.detail;

    let seq = 0;
    const ticket = async (as) => { const tk = id(); const out = await push([op('ticket.create', { id: tk, store_id: store })], as); if (tag(out[0]) !== 'applied') throw new Error('ticket: ' + tag(out[0])); return tk; };
    const add = (tk, o) => { const lid = lineId(); return [lid, op('ticket.add_line', { id: lid, ticket_id: tk, qty: 1000, ...o })]; };
    const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
    const receiptOp = (tk, payments, extra = {}) => { const rc = id(); seq++; return [rc, op('receipt.create', { id: rc, ticket_id: tk, store_id: store, device_id: dev, number: 'GR-' + seq, device_seq: seq, device_time: new Date().toISOString(), payments, ...extra })]; };
    // `as`: who is at the till for this operation (the login pushing stays the owner, who vouches for staff, as a till's login does)
    const refundOp = (rc, lines, payments, extra = {}, as) => { const rf = id(); seq++; return [rf, op('refund.create', { id: rf, refund_of: rc, store_id: store, device_id: dev, number: 'GR-R' + seq, device_seq: seq, device_time: new Date().toISOString(), reason: 'exchange', lines, payments, ...extra }, as)]; };
    // the owner, or a member of staff, tries something the server may refuse: what it said, with the transaction kept whole
    const tryApp = async (sql, params) => {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      await c.query('SAVEPOINT tryapp');
      let said = null;
      try { await c.query(sql, params); await c.query('RELEASE SAVEPOINT tryapp'); }
      catch (e) { said = e.message; await c.query('ROLLBACK TO SAVEPOINT tryapp'); }
      await c.query('RESET ROLE');
      return said;
    };
    // a dress sold for cash, as the till sends it; daysAgo dates the sale by the till's clock (a receipt is never updated)
    const saleOf = async (amount, as, daysAgo = 0) => {
      const tk = await ticket(as);
      const [l, o1] = add(tk, { item_id: dress, name_snapshot: 'Dress', unit_price: amount });
      const [rc, o2] = receiptOp(tk, [{ payment_type_id: cash, amount }], daysAgo ? { device_time: ago(daysAgo) } : {});
      const out = await push([o1, o2], as);
      if (tags(out) !== 'applied applied') throw new Error('sale: ' + tags(out) + ' ' + JSON.stringify(out));
      return { rc, l, tk };
    };
    const exch = (await one(`select id from payment_types where tenant_id = $1 and kind = 'exchange' and deleted_at is null`, [tid])).id;
    const set = (data) => c.query(`update pos_settings set data = data || $2::jsonb where tenant_id = $1`, [tid, JSON.stringify(data)]);
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    let slips = 0;
    // a slip printed for a sale: what the till sends
    const print = (rc, extra = {}) => { const g = id(); slips++; return [g, op('gift.print', { id: g, code: 'GRTEST' + String(slips).padStart(4, '2'), receipt_id: rc, store_id: store, device_id: dev, valid_to: day(5), printed_at: new Date().toISOString(), ...extra })]; };
    const swap = (s, gift, extra = {}, as) => refundOp(s.rc, [{ ticket_line_id: s.l, qty: extra.qty ?? 1000 }], [{ payment_type_id: extra.type ?? exch, amount: extra.amount ?? 59000 }], { gift: { id: gift }, ...(extra.more ?? {}) }, as);
    const slip = (g) => one(`select *, valid_to::text as valid from gift_receipts where id = $1`, [g]);
    await set({ returns: 'refund', returnDays: 7 });

    // ---- T1 a slip is kept ----
    {
      const s = await saleOf(59000);
      const [g, o1] = print(s.rc, { lines: [{ ticket_line_id: s.l, qty: 1000 }] });
      const out = await push([o1], owner);
      const row = await slip(g);
      check('T1 a printed slip is kept: open, its date, what is on it, none of it back', tag(out[0]) === 'applied' && row.status === 'open' && row.valid === day(5) && row.lines.length === 1 && row.lines[0].line === s.l && row.lines[0].name === 'Dress' && row.lines[0].qty === 1000 && row.lines[0].back === 0, tag(out[0]) + ' ' + JSON.stringify(row));
      const [g2, o2] = print(s.rc);
      check('T1 with no lines named, everything on the receipt is on it', tag((await push([o2]))[0]) === 'applied' && (await slip(g2)).lines[0].qty === 1000);
      const said = async (o) => tag((await push([o]))[0]);
      check('T1 more of a line than was sold is refused', (await said(print(s.rc, { lines: [{ ticket_line_id: s.l, qty: 2000 }] })[1])) === 'rejected:bad-line');
      check('T1 a line of another sale is refused', (await said(print(s.rc, { lines: [{ ticket_line_id: id(), qty: 1000 }] })[1])) === 'rejected:bad-line');
      check('T1 a slip with nothing on it is refused', (await said(print(s.rc, { lines: [] })[1])) === 'rejected:bad-payload');
      check('T1 a receipt that is not there is refused', (await said(print(id())[1])) === 'rejected:bad-receipt');
      check('T1 a date years away is refused', (await said(print(s.rc, { valid_to: day(900) })[1])) === 'rejected:bad-payload');
      check('T1 a number already given is refused', (await said(print(s.rc, { code: row.code })[1])) === 'rejected:conflict');
      const pulled = await pull(0, 500);
      check('T1 the pull sends the slips to the tills', (pulled.changes.gift_receipts || []).some((x) => x.id === g && x.code === row.code && x.lines.length === 1));
      // a page of one row at a time reaches every slip, and then there is no more
      const seen = new Set();
      let cursor = 0, more = true, turns = 0;
      while (more && turns++ < 400) { const p = await pull(cursor, 1); p.changes.gift_receipts.forEach((x) => seen.add(x.id)); if (p.has_more && p.next_cursor <= cursor) break; cursor = p.next_cursor; more = p.has_more; }
      check('T1 pulled a row at a time, every slip comes and the pull ends', !more && seen.has(g) && seen.has(g2), turns + ' pulls');
      const again = { ...o1 };
      check('T1 sent twice, it is kept once', (await push([again]))[0].replayed === true);
    }

    // ---- T2 exchanged, past the ordinary window ----
    {
      const s = await saleOf(59000, undefined, 9);
      const [g, o1] = print(s.rc, { lines: [{ ticket_line_id: s.l, qty: 1000 }] });
      await push([o1]);
      const cashBack = await push([swap(s, g, { type: cash })[1]]);
      check('T2 no money back on a gift receipt, though the shop refunds', tag(cashBack[0]) === 'rejected:refund-policy', tag(cashBack[0]));
      const [rf, o2] = swap(s, g, {}, cara);
      const out = await push([o2], owner);
      const row = await slip(g);
      check('T2 nine days old with a 7-day window, Cara alone, the slip still good: taken, nothing flagged', tag(out[0]) === 'applied' && (await reviews(rf)) === '', tag(out[0]) + ' ' + (await reviews(rf)));
      const kept = async () => (await one(`select data->'returnDays' as d from pos_settings where tenant_id = $1`, [tid])).d;
      check('T2 and the shop\'s own days to return are as they were', (await kept()) === 7 && (await one('select needs_review from receipts where id = $1', [rf])).needs_review === false, String(await kept()));
      const plainOld = await saleOf(59000, undefined, 9);
      const [rfo, oo] = refundOp(plainOld.rc, [{ ticket_line_id: plainOld.l, qty: 1000 }], [{ payment_type_id: exch, amount: 59000 }], {}, cara);
      await push([oo], owner);
      check('T2 with no slip, past the ordinary window, Cara alone is still flagged', (await reviews(rfo)) === 'refund-unapproved', await reviews(rfo));
      check('T2 the slip is used up, by that exchange', row.status === 'used' && row.refund_id === rf && row.used_at !== null && row.lines[0].back === 1000, JSON.stringify(row));
    }

    // ---- T2b brought back with no slip shown: on the sale's own receipt, or on another slip ----
    {
      const plain = (s, qty, type, amount) => refundOp(s.rc, [{ ticket_line_id: s.l, qty }], [{ payment_type_id: type, amount }]);
      const s = await saleOf(59000);
      const [g, o1] = print(s.rc);
      const [twin, o1b] = print(s.rc);
      await push([o1, o1b]);
      const [rf, o2] = plain(s, 1000, exch, 59000);
      const out = await push([o2]);
      const row = await slip(g);
      check('T2b exchanged on the sale\'s own receipt: the slip is used up too, by that exchange', tag(out[0]) === 'applied' && row.status === 'used' && row.refund_id === rf && row.used_at !== null && row.lines[0].back === 1000, tag(out[0]) + ' ' + JSON.stringify(row));
      check('T2b and so is a second slip for the same goods', (await slip(twin)).status === 'used');
      const s2 = await saleOf(59000);
      await push([plain(s2, 1000, cash, 59000)[1]]);
      const [g2, o3] = print(s2.rc);
      check('T2b a slip that reaches the server after the goods came back is not open', tag((await push([o3]))[0]) === 'applied' && (await slip(g2)).status === 'used');
      // three sold, one on a slip
      const tk = await ticket();
      const [l, a] = add(tk, { item_id: dress, name_snapshot: 'Dress', unit_price: 59000, qty: 3000 });
      const [rc, b] = receiptOp(tk, [{ payment_type_id: cash, amount: 177000 }]);
      const [g3, o4] = print(rc, { lines: [{ ticket_line_id: l, qty: 1000 }] });
      const three = { rc, l };
      const sent = await push([a, b, o4, plain(three, 2000, exch, 118000)[1]]);
      check('T2b two of three back, the one on the slip still out: the slip stands', tags(sent) === 'applied applied applied applied' && (await slip(g3)).status === 'open' && (await slip(g3)).lines[0].back === 0, tags(sent));
      await push([plain(three, 1000, exch, 59000)[1]]);
      check('T2b the last one back: used up', (await slip(g3)).status === 'used');
    }

    // ---- T3 past its own date ----
    {
      const s = await saleOf(59000, undefined, 20);
      const [g, o1] = print(s.rc, { valid_to: day(-3), lines: [{ ticket_line_id: s.l, qty: 1000 }] });
      await push([o1]);
      check('T3 past its date, Cara alone, from a login that vouches for nobody: refused', tag((await push([swap(s, g)[1]], cara))[0]) === 'rejected:forbidden');
      const [rf, o2] = swap(s, g, { more: { approved_by: owner } }, cara);
      const out = await push([o2], owner);
      check('T3 past its date, the owner approving: taken, nothing flagged', tag(out[0]) === 'applied' && (await reviews(rf)) === '' && (await slip(g)).status === 'used', tag(out[0]) + ' ' + (await reviews(rf)));
      // made offline on the last day, sent three days later
      const s2 = await saleOf(59000, undefined, 20);
      const [g2, o3] = print(s2.rc, { valid_to: day(-3) });
      const [rf2, o4] = swap(s2, g2, { more: { device_time: ago(4) } }, cara);
      const late = await push([o3, o4], owner);
      check('T3 exchanged offline before its date and sent after it: not late', tags(late) === 'applied applied' && (await reviews(rf2)) === '', tags(late) + ' ' + (await reviews(rf2)));
    }

    // ---- T4 two of the same, one brought back, then the other ----
    {
      const tk = await ticket();
      const [l, a1] = add(tk, { item_id: mug, name_snapshot: 'Mug', unit_price: 11500, qty: 2000 });
      const [rc, a2] = receiptOp(tk, [{ payment_type_id: cash, amount: 23000 }]);
      const [g, a3] = print(rc, { lines: [{ ticket_line_id: l, qty: 2000 }] });
      const s = { rc, l };
      const [, a4] = swap(s, g, { amount: 11500 });
      const out = await push([a1, a2, a3, a4]);
      let row = await slip(g);
      check('T4 one of two back: still open, one left on it', tags(out) === 'applied applied applied applied' && row.status === 'open' && row.lines[0].back === 1000, tags(out) + ' ' + JSON.stringify(row.lines));
      const out2 = await push([swap(s, g, { amount: 11500 })[1]]);
      row = await slip(g);
      check('T4 the other back: used up', tag(out2[0]) === 'applied' && row.status === 'used' && row.lines[0].back === 2000, JSON.stringify(row.lines));
    }

    // ---- T5 cancelled; used already; nobody knows it ----
    {
      const s = await saleOf(59000);
      const [g, o1] = print(s.rc);
      await push([o1]);
      check('T5 cancelled with no reason: refused', /bad-payload/.test((await cancel(g, ' ')) || ''));
      check('T5 cancelled with a reason: done', (await cancel(g, 'printed twice')) === null);
      const row = await slip(g);
      check('T5 it says who, when and why', row.status === 'void' && row.void_reason === 'printed twice' && row.voided_by === owner && row.voided_at !== null);
      check('T5 cancelled twice: refused', /gift-closed/.test((await cancel(g, 'again')) || ''));
      const [rf, o2] = swap(s, g);
      const out = await push([o2]);
      check('T5 taken all the same by a till that had not heard: stored, flagged as cancelled', tag(out[0]) === 'applied' && out[0].data.needs_review === true && (await reviews(rf)) === 'gift-receipt-refused' && (await detail(rf, 'gift-receipt-refused')).why === 'void' && (await slip(g)).status === 'void', tag(out[0]) + ' ' + (await reviews(rf)));
      const s2 = await saleOf(59000);
      const [rf2, o3] = swap(s2, id());
      const out2 = await push([o3]);
      check('T5 a slip nobody printed: stored, flagged as not found', tag(out2[0]) === 'applied' && (await detail(rf2, 'gift-receipt-refused')).why === 'not-found', tag(out2[0]));
      // a cancelled slip opens no window of its own
      const s3 = await saleOf(59000, undefined, 9);
      const [g3, o4] = print(s3.rc);
      await push([o4]);
      await cancel(g3, 'lost');
      check('T5 a cancelled slip lets nobody past the ordinary window', tag((await push([swap(s3, g3)[1]], cara))[0]) === 'rejected:forbidden');
      // a slip of one sale shown for another
      const s4 = await saleOf(59000), s5 = await saleOf(59000);
      const [g4, o5] = print(s4.rc);
      await push([o5]);
      const [rf5, o6] = swap(s5, g4);
      await push([o6]);
      check('T5 a slip of another sale: flagged, and that slip is left as it was', (await detail(rf5, 'gift-receipt-refused')).why === 'other-sale' && (await slip(g4)).lines[0].back === 0);
      // one mug on the slip, two of them exchanged with it
      const tk = await ticket();
      const [l, a1] = add(tk, { item_id: mug, name_snapshot: 'Mug', unit_price: 11500, qty: 2000 });
      const [rc, a2] = receiptOp(tk, [{ payment_type_id: cash, amount: 23000 }]);
      const [g6, a3] = print(rc, { lines: [{ ticket_line_id: l, qty: 1000 }] });
      const [rf6, a4] = swap({ rc, l }, g6, { qty: 2000, amount: 23000 });
      const o7 = await push([a1, a2, a3, a4]);
      check('T5 more brought back than is on the slip: flagged, the slip used up and not past it', tags(o7) === 'applied applied applied applied' && (await reviews(rf6)) === 'gift-receipt-refused' && (await slip(g6)).lines[0].back === 1000 && (await slip(g6)).status === 'used', tags(o7) + ' ' + (await reviews(rf6)));
    }

    // ---- T6 another shop's, and delete all transactions ----
    {
      const other = (await one(`select platform.create_tenant_of_type($1,'Gift Other','Main','GR2','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [other.tenant_id]);
      const seen = (await c.query('select count(*)::int as n from gift_receipts')).rows[0].n;
      await c.query('RESET ROLE');
      check('T6 another shop sees none of them', seen === 0, String(seen));
      check('T6 a shop with gift receipts can delete all transactions', (await tryApp('select purge_transactions($1, $2)', [tid, owner])) === null);
      check('T6 and they are gone', (await one('select count(*)::int as n from gift_receipts where tenant_id = $1', [tid])).n === 0);
    }
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
  console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED');
  process.exit(failures === 0 ? 0 : 1);
})().catch((e) => { console.error('SUITE_FAILED:' + (e.stack || e.message)); process.exit(1); });
