// bulk-orders.test.cjs — one supplier order for all branches (web/lib/bulk-orders.ts, and its pages in the back office).
// Head office writes one order that says how many each branch gets, or fills it from what they are low on; sent, it is
// a purchase order at each branch, or one at the branch it is all delivered to, whose stock is then sent on, as much
// as arrived and once. A login of one branch makes none, and sees only what is delivered to it.
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/bulk-orders.test.cjs
const crypto = require('crypto');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { open, code, text, rowsOf, element } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra));
  if (!cond) failures++;
}
const id = () => crypto.randomUUID();

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  const all = async (sql, params) => (await c.query(sql, params)).rows;
  const attempt = async (fn) => {
    await c.query('savepoint a');
    try { const r = await fn(); await c.query('release savepoint a'); return r; } catch (e) { await c.query('rollback to savepoint a'); return { error: e.message }; }
  };
  try {
    const tid = id(), them = id();
    await c.query(`insert into tenants (id, tenant_id, name, plan, business_type) values ($1,$1,'BO-Probe','premium','retail'), ($2,$2,'BO-Other','premium','retail')`, [tid, them]);
    const N = 5;
    const shops = [];
    for (let n = 1; n <= N; n++) shops[n] = (await one(`insert into stores (tenant_id, name, code, address, phone, created_at) values ($1,$2,$3,$4,$5, clock_timestamp()) returning id`, [tid, 'Shop0' + n, 'BO' + n, n + ' Royal Road', '465 000' + n])).id;
    const theirs = (await one(`insert into stores (tenant_id, name, code) values ($1,'Theirs','BO9') returning id`, [them])).id;
    const role = async (name, perms) => (await one(`insert into roles (tenant_id, name, permissions) values ($1,$2,$3::jsonb) returning id`, [tid, name, JSON.stringify(perms)])).id;
    const emp = async (name, r, at = []) => {
      const e = (await one(`insert into employees (tenant_id, name, role_id) values ($1,$2,$3) returning id`, [tid, name, r])).id;
      for (const s of at) await c.query(`insert into employee_stores (tenant_id, employee_id, store_id) values ($1,$2,$3)`, [tid, e, s]);
      return e;
    };
    const owner = await emp('Olga', await role('Owner', ['*']));
    const mgrRole = await role('Manager', ['stock.view', 'stock.receive', 'stock.adjust', 'backoffice.access']);
    const mgr = []; for (let n = 1; n <= N; n++) mgr[n] = await emp('Mgr0' + n, mgrRole, [shops[n]]);
    const viewer = await emp('Vic', await role('Viewer', ['stock.view', 'backoffice.access']));
    const supplier = (await one(`insert into suppliers (tenant_id, name, phone) values ($1,'Soap maker','212 0000') returning id`, [tid])).id;
    const theirSup = (await one(`insert into suppliers (tenant_id, name) values ($1,'Not ours') returning id`, [them])).id;
    const item = async (name, sup, track = true) => (await one(`insert into items (tenant_id, name, price, cost, track_stock, supplier_id, sku) values ($1,$2,10000,4000,$3,$4,$5) returning id`, [tid, name, track, sup, name.toUpperCase()])).id;
    const soap = await item('Soap', supplier), shirt = await item('Shirt', supplier), rope = await item('Rope', null), fee = await item('Fee', null, false);
    const red = (await one(`insert into item_variants (tenant_id, item_id, name, price, cost) values ($1,$2,'Red',10000,6000) returning id`, [tid, shirt])).id;
    await c.query(`select ensure_pos_basics($1)`, [tid]);

    // as the back office asks and changes: the tenant's role, and the branches a login is limited to
    const bulk = code(c, { tenantId: tid, employeeId: owner, mode: 'retail' }, 'lib/bulk-orders.ts');
    const by = (employee) => ({ tenant: tid, employee });
    const as = (scope) => async (fn) => {
      const list = scope ? '{' + scope.join(',') + '}' : '';
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true), set_config('app.write_branches', $2, true)`, [tid, list]);
      try { return await fn(); } finally { await c.query('RESET ROLE').then(() => c.query(`select set_config('app.tenant_id','',true), set_config('app.write_branches','',true)`)).catch(() => {}); }
    };
    const run = as(null);
    const save = (o, who = owner, q = run) => attempt(() => q(() => bulk.saveBulk(c, by(who), { id: o.id, supplier: o.supplier ?? supplier, deliver: o.deliver ?? 'each', deliverTo: o.to, note: o.note, lines: o.lines ?? [] })));
    const at = (...q) => Object.fromEntries(q.map((n, i) => [shops[i + 1], n * 1000]).filter(([, n]) => n !== 0));
    const line = (it, va, cost, where) => ({ item_id: it, variant_id: va, unit_cost: cost, at: where });
    const orders = (b) => all(`select o.id, s.name as store, o.status, o.number, (select json_agg(json_build_array(l.item_id, l.variant_id, l.qty, l.unit_cost::int) order by l.unit_cost) from purchase_order_lines l where l.order_id = o.id) as lines
                                 from purchase_orders o join stores s on s.id = o.store_id where o.bulk_id = $1 order by s.name`, [b]);
    const level = async (n, it, va = null) => (await one(`select qty from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3 and variant_id is not distinct from $4`, [tid, shops[n], it, va]))?.qty ?? 0;
    const arrive = async (order, qtys, who = owner) => c.query(`select delivery_receive($1,$2,$3,null,$4,null,current_date,null,null,$5::jsonb)`,
      [tid, who, id(), order, JSON.stringify(qtys.map(([it, va, q, cost]) => ({ item_id: it, variant_id: va, qty: q, unit_cost: cost })))]);

    // ---- who may, and what is refused ----
    let r = await save({}, mgr[2]);
    check('A1 a login of one branch does not order for all', r.error === 'company-only', JSON.stringify(r));
    r = await save({}, viewer);
    check('A2 nor one whose role does not order', r.error === 'forbidden', JSON.stringify(r));
    check('A3 a supplier must be ours', (await save({ supplier: theirSup })).error === 'unknown-supplier');
    check('A4 and the branch it is delivered to', (await save({ deliver: 'one', to: theirs })).error === 'unknown-store' && (await save({ deliver: 'one' })).error === 'unknown-store');
    check('A5 and every branch on it', (await save({ lines: [line(soap, null, 4000, { [theirs]: 1000 })] })).error === 'unknown-store');
    check('A6 a quantity below zero, a product twice, one with sizes, one not counted', (await save({ lines: [line(soap, null, 4000, { [shops[1]]: -1000 })] })).error === 'bad-line'
      && (await save({ lines: [line(soap, null, 4000, {}), line(soap, null, 4000, {})] })).error === 'bad-line'
      && (await save({ lines: [line(shirt, null, 4000, {})] })).error === 'pick-variant' && (await save({ lines: [line(fee, null, 0, {})] })).error === 'not-counted');
    check('A7 none of which left anything behind', (await one(`select count(*)::int as n from bulk_orders where tenant_id = $1`, [tid])).n === 0);

    // ---- one part to each branch ----
    r = await save({ note: 'Mornings only', lines: [line(soap, null, 4000, at(5, 0, 3)), line(shirt, red, 6000, at(1, 2)), line(rope, null, 100, {})] });
    const b1 = r.id;
    check('B1 a draft with a number of its own', r.number === 'B-0001', JSON.stringify(r));
    r = await save({ id: b1, note: 'Mornings only', lines: [line(soap, null, 4000, at(5, 0, 4)), line(shirt, red, 6000, at(1, 2)), line(rope, null, 100, {})] });
    check('B2 saved again it is the same one, as typed now', r.id === b1 && (await one(`select sum(p.qty)::int as n from bulk_order_splits p join bulk_order_lines l on l.id = p.line_id where l.bulk_id = $1`, [b1])).n === 12000, JSON.stringify(r));
    check('B3 it moves nothing and is no branch\'s order yet', (await orders(b1)).length === 0);
    const send = (b, who = owner) => attempt(async () => ({ n: await run(() => bulk.sendBulk(c, by(who), b)) }));
    check('B4 a branch does not send it', (await send(b1, mgr[1])).error === 'company-only');
    r = await send(b1);
    let o = await orders(b1);
    check('B5 sent, it is one order at each branch that gets something', r.n === 3 && o.map((x) => x.store + ':' + x.status).join() === 'Shop01:sent,Shop02:sent,Shop03:sent', JSON.stringify([r, o]));
    check('B6 with its own part, at the cost on the order', JSON.stringify(o[0].lines) === JSON.stringify([[soap, null, 5000, 4000], [shirt, red, 1000, 6000]]) && JSON.stringify(o[1].lines) === JSON.stringify([[shirt, red, 2000, 6000]]), JSON.stringify(o));
    check('B7 a product nobody gets is off it', (await one(`select count(*)::int as n from bulk_order_lines where bulk_id = $1`, [b1])).n === 2);
    check('B8 and it is fixed', (await send(b1)).error === 'not-draft' && (await save({ id: b1, lines: [] })).error === 'not-draft');
    check('B9 an order with nothing on it is not sent', (await send((await save({})).id)).error === 'no-lines');
    await arrive(o[0].id, [[soap, null, 5000, 4000], [shirt, red, 1000, 6000]], mgr[1]);
    check('B10 a branch receives its own, into its own stock', (await level(1, soap)) === 5000 && (await level(3, soap)) === 0 && (await orders(b1))[0].status === 'received');
    const cancel = (b) => attempt(async () => { await run(() => bulk.cancelBulk(c, by(owner), b)); return {}; });
    check('B11 once something arrived it is not cancelled as a whole', (await cancel(b1)).error === 'already-received' && (await orders(b1))[1].status === 'sent');
    const b2 = (await save({ lines: [line(soap, null, 4000, at(1, 1))] })).id; await send(b2);
    check('B12 before that it is, at every branch', !(await cancel(b2)).error && (await orders(b2)).every((x) => x.status === 'cancelled') && (await cancel(b2)).error === 'not-open');

    // ---- filled from what the branches are low on ----
    await c.query(`update purchase_orders set status = 'closed' where tenant_id = $1 and status = 'sent'`, [tid]);
    const point = async (n, it, va, lo, buy) => {
      const was = await c.query(`update stock_levels set reorder_point = $5, reorder_qty = $6 where tenant_id = $1 and store_id = $2 and item_id = $3 and variant_id is not distinct from $4`, [tid, shops[n], it, va, lo, buy]);
      if (!was.rowCount) await c.query(`insert into stock_levels (tenant_id, store_id, item_id, variant_id, qty, avg_cost, reorder_point, reorder_qty) values ($1,$2,$3,$4,0,0,$5,$6)`, [tid, shops[n], it, va, lo, buy]);
    };
    await point(1, soap, null, 5000, 10000); // holds 5, low at 5: buys 10
    await point(2, soap, null, 3000, 4000); //  holds 0, low at 3: buys 4
    await point(4, soap, null, 6000, null); //  typed already below: left as it is
    await point(5, rope, null, 9000, null); //  another supplier's
    const b3 = (await save({ lines: [line(soap, null, 3900, at(0, 0, 0, 2))] })).id;
    const n = await run(() => bulk.fillLow(c, by(owner), b3));
    const got = (await all(`select s.name, p.qty from bulk_order_splits p join bulk_order_lines l on l.id = p.line_id join stores s on s.id = p.store_id where l.bulk_id = $1 order by 1`, [b3])).map((x) => x.name + ' ' + x.qty).join();
    check('C1 it adds what each branch is low on, of this supplier, and leaves what was typed', n === 2 && got === 'Shop01 10000,Shop02 4000,Shop04 2000', `${n} ${got}`);
    check('C2 at the cost that was typed', (await one(`select unit_cost::int as u from bulk_order_lines where bulk_id = $1`, [b3])).u === 3900);
    await send(b3);
    const b4 = (await save({})).id;
    const again = await run(() => bulk.fillLow(c, by(owner), b4));
    const more = await all(`select s.name, p.qty from bulk_order_splits p join bulk_order_lines l on l.id = p.line_id join stores s on s.id = p.store_id where l.bulk_id = $1`, [b4]);
    check('C3 what is on its way is not ordered twice: only the branch still short of 4 is', again === 1 && more[0].name === 'Shop04' && more[0].qty === 4000, JSON.stringify(more));

    // ---- all of it to one branch, and shared out from there ----
    const b5 = (await save({ deliver: 'one', to: shops[2], lines: [line(rope, null, 100, at(4, 4, 4)), line(shirt, red, 6000, at(2))] })).id;
    r = await send(b5); o = await orders(b5);
    check('D1 one order, at the branch it is delivered to, for all of it', r.n === 1 && o.length === 1 && o[0].store === 'Shop02' && JSON.stringify(o[0].lines) === JSON.stringify([[rope, null, 12000, 100], [shirt, red, 2000, 6000]]), JSON.stringify(o));
    const split = (lines, seen, who = mgr[2], q = as([shops[2]])) => attempt(async () => ({ n: await q(() => bulk.splitBulk(c, by(who), b5, lines, seen)) }));
    const to = (k, it, va, q) => ({ store: shops[k], item: it, variant: va, qty: q });
    r = await split([to(1, rope, null, 1000)], 0);
    check('D2 nothing is sent on before it arrives', /^not-enough-stock:/.test(r.error ?? ''), JSON.stringify(r));

    // the pages, as head office, as the branch it is delivered to, and as another
    const base = (e, scope) => ({ tenantId: tid, employeeId: e, mode: 'retail', premium: true, mra: 'off', branches: true, scope, scopeNames: [] });
    const boss = base(owner, null), hub = base(mgr[2], [shops[2]]), third = base(mgr[3], [shops[3]]);
    const HREF = '/backoffice/purchase-orders/bulk';
    const paper = (b) => ({ params: { id: b }, file: 'backoffice/purchase-orders/bulk/[id]' });
    const see = (ctx, href, more) => attempt(async () => { const html = await open(c, ctx, href, {}, more); return { html, says: text(html), rows: rowsOf(html) }; });
    let p = await see(boss, HREF);
    check('E1 the list: where each is delivered, and how far it is', !p.error && p.rows.some((x) => /^B-0001 .*Soap maker/.test(x)) && p.rows.some((x) => x.includes('Shop02 for 3 branches')) && p.says.includes('Start the order'), p.error ?? JSON.stringify(p.rows));
    p = await see(hub, HREF);
    check('E2 a branch sees only what is delivered to it, and starts none', !p.error && p.rows.length === 2 && p.rows[1].includes('Shop02') && !p.says.includes('Start the order'), p.error ?? JSON.stringify(p.rows));
    p = await see(third, HREF);
    check('E3 another sees none', !p.error && p.rows.length === 0 && !/B-000/.test(p.says), p.error ?? p.says);
    check('E4 nor opens one by its address', (await see(third, HREF + '/' + b5, paper(b5))).error === 'not found');
    p = await see(boss, HREF + '/' + b4, paper(b4));
    check('E5 a draft opens to be written, with what each branch holds', !p.error && p.says.includes('Save and send') && p.html.includes('What to order'), p.error);
    p = await see(boss, HREF + '/' + b1, paper(b1));
    check('E6 a sent one says how each branch stands', !p.error && p.rows.some((x) => /^Shop01 \| PO-\d+ \| Received \| 6 \| 6/.test(x)) && p.rows.some((x) => /^Shop03 \| PO-\d+ \| Closed \| 4 \| None/.test(x)), p.error ?? JSON.stringify(p.rows));
    check('E7 and on paper what goes where, with the address', /Deliver to Shop03 3 Royal Road, 465 0003/.test(p.says ?? ''), p.says);
    p = await see(hub, HREF + '/' + b5, paper(b5));
    check('E8 the branch it is all delivered to is told to receive it first', !p.error && p.says.includes('Once Shop02 has received it') && !p.says.includes('Send to the branches'), p.error ?? p.says);
    const po = (await orders(b1))[2].id;
    p = await see(base(mgr[3], [shops[3]]), '/backoffice/purchase-orders/' + po, { params: { id: po }, file: 'backoffice/purchase-orders/[id]' });
    check('E9 a branch\'s own part says it is part of one', !p.error && p.says.includes('Head office made it'), p.error ?? p.says);
    p = await see(boss, '/backoffice/purchase-orders/' + po, { params: { id: po }, file: 'backoffice/purchase-orders/[id]' });
    check('E9 and to head office which', !p.error && p.html.includes(`${HREF}/${b1}`), p.error ?? p.says);

    // half the rope arrives, and all the shirts
    await arrive(o[0].id, [[rope, null, 6000, 100], [shirt, red, 2000, 6000]], mgr[2]);
    p = await see(hub, HREF + '/' + b5, paper(b5));
    const sending = JSON.parse((/name="lines" value="([^"]*)"/.exec(p.html ?? '') ?? [, '[]'])[1].replace(/&quot;/g, '"'));
    const plan = sending.map((l) => `${shops.indexOf(l.store)}:${l.item === rope ? 'rope' : 'shirt'}:${l.qty}`).sort().join();
    check('F1 half arrived: the page proposes half each, and the shirts whole', plan === '1:rope:2000,1:shirt:2000,3:rope:2000', p.error ?? plan);
    check('F2 a manager of another branch cannot send it on', /other-branch|unknown-order/.test((await split(sending, 0, mgr[3], as([shops[3]]))).error ?? ''));
    // through the form's own action, as the page posts it
    const act = await element(c, hub, HREF + '/' + b5, 'action', paper(b5)) ?? await element(c, hub, HREF + '/' + b5, 'split', paper(b5));
    const form = new FormData();
    for (const [k, v] of Object.entries({ id: b5, seen: '0', lines_ok: '1', lines: JSON.stringify(sending) })) form.set(k, v);
    // (each posting is a transaction of its own there: one that is refused leaves nothing)
    const post = async () => {
      await c.query('savepoint p');
      const where = await act(form).then(() => '', (e) => decodeURIComponent(e.message));
      await c.query(/[?&]ok=/.test(where) ? 'release savepoint p' : 'rollback to savepoint p');
      return where;
    };
    const said = await post();
    check('F3 sent on: a transfer to each, off this branch\'s shelf', /ok=Sent: 2 transfers are on their way/.test(said) && (await level(2, rope)) === 2000 && (await level(2, shirt, red)) === 0, said);
    const tr = await all(`select t.status, t.to_store, t.note from stock_transfers t where t.bulk_id = $1 order by t.number`, [b5]);
    check('F4 each on its way, saying which order it is of', tr.length === 2 && tr.every((t) => t.status === 'sent' && t.note === 'From order B-0006'), JSON.stringify(tr));
    const twice = await post();
    check('F5 pressed twice it goes once', /err=Some of this was sent on since/.test(twice) && (await level(2, rope)) === 2000, twice);
    r = await split([to(1, soap, null, 1000)], 2);
    check('F6 only what is on the order is sent on from it', r.error === 'unknown-line', JSON.stringify(r));
    r = await split([], 2);
    check('F6 and not nothing', r.error === 'no-lines', JSON.stringify(r));
    p = await see(hub, HREF + '/' + b5, paper(b5));
    check('F7 the page then has nothing more to propose', !p.error && /name="lines" value="\[\]"/.test(p.html) && p.rows.some((x) => /^T-\d+ \| Shop01 \| On its way \| 4/.test(x)), p.error ?? JSON.stringify(p.rows));
    await arrive(o[0].id, [[rope, null, 6000, 100]], mgr[2]);
    p = await see(boss, HREF + '/' + b5, paper(b5));
    const rest = JSON.parse(/name="lines" value="([^"]*)"/.exec(p.html)[1].replace(/&quot;/g, '"'));
    check('F8 the rest arrives: what is still owed, to each', rest.map((l) => `${shops.indexOf(l.store)}:${l.qty}`).sort().join() === '1:2000,3:2000', JSON.stringify(rest));
    check('F9 head office may send it on too', (await split(rest, 2, owner, run)).n === 2 && (await level(2, rope)) === 4000);
    p = await see(boss, HREF + '/' + b5, paper(b5));
    check('F10 and then there is no more to send', !p.error && !p.says.includes('Send to the branches'));
    // the draft's own form: written, filled and sent, then cancelled, as the page posts it
    const b7 = (await save({})).id;
    const posted = async (name, b, fields) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ id: b, ...fields })) f.set(k, v);
      return (await element(c, boss, HREF + '/' + b, name, paper(b)))(f).then(() => '', (e) => decodeURIComponent(e.message));
    };
    const draft = { supplier, deliver: 'each', expected: '2027-01-15', note: ' Before noon ', lines_ok: '1', lines: JSON.stringify([line(soap, null, 4000, at(0, 0, 2))]) };
    let went = await posted('save', b7, { ...draft, then: '' });
    const kept = await one(`select expected_on::text as day, note from bulk_orders where id = $1`, [b7]);
    check('F11 the form saves it, with its day and its note', /ok=Order saved/.test(went) && kept.day === '2027-01-15' && kept.note === 'Before noon', went + JSON.stringify(kept));
    went = await posted('save', b7, { ...draft, then: 'low' });
    check('F12 fills it', /ok=Saved/.test(went), went);
    went = await posted('save', b7, { ...draft, then: 'send' });
    check('F13 and sends it, the day on each branch\'s own order', /ok=Order sent/.test(went) && (await one(`select expected_on::text as day from purchase_orders where bulk_id = $1`, [b7])).day === '2027-01-15', went);
    went = await posted('cancel', b7, {});
    check('F14 and cancels it', /ok=Order cancelled/.test(went) && (await orders(b7)).every((x) => x.status === 'cancelled'), went);
    p = await see(boss, '/backoffice/purchase-orders');
    check('G1 Purchase orders leads to it for head office', !p.error && p.html.includes(HREF), p.error);
    p = await see(hub, '/backoffice/purchase-orders');
    check('G1 and not for a branch', !p.error && !p.html.includes(HREF), p.error);
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
