// transfers-at-once.test.cjs — stock between branches with two people at it at the same moment
// (web/lib/stock-between.ts, till-transfers.ts). One transfer received by two at once arrives once; a till's send, sent
// again while the first is still being done, leaves once; the last of a product goes to one of two who send it; one
// request is answered once; an order for all branches is sent once and shared out once; and sends that name the same products in
// opposite orders wait for each other. And a transfer of 500 lines, the most a form takes, is timed.
// It needs what one transaction cannot show, so it commits: a client of its own, removed at the end.
// Usage: node db/tests/transfers-at-once.test.cjs
const crypto = require('crypto');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { code } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra));
  if (!cond) failures++;
}
const id = () => crypto.randomUUID();
const MANY = 500;

(async () => {
  const open = async () => {
    const k = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
    await k.connect();
    return k;
  };
  const [c, a, b] = await Promise.all([open(), open(), open()]);
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  const t = id();
  // a transaction as the app opens one: what it answered, or what it refused
  const tx = async (k, fn) => {
    await k.query('begin; set local role app_user');
    await k.query(`select set_config('app.tenant_id', $1, true)`, [t]);
    try { const r = await fn(k); await k.query('commit'); return { r }; } catch (e) { await k.query('rollback'); return { error: e.message }; }
  };
  // two at once: the first holds what it took until the second has asked for it and waits
  const both = async (first, second) => {
    const pid = (await b.query('select pg_backend_pid() as p')).rows[0].p;
    let other;
    const r1 = await tx(a, async (k) => {
      const r = await first(k);
      other = tx(b, second);
      for (let n = 0; n < 200; n++) {
        if ((await one(`select wait_event_type as w from pg_stat_activity where pid = $1`, [pid]))?.w === 'Lock') return r;
      }
      throw new Error('the second never waited for the first');
    });
    return [r1, await other];
  };
  try {
    await c.query(`insert into tenants (id, tenant_id, name, plan, business_type) values ($1,$1,'AtOnce-Probe','premium','retail')`, [t]);
    const store = async (name, no) => (await one(`insert into stores (tenant_id, name, code, created_at) values ($1,$2,$3, clock_timestamp()) returning id`, [t, name, no])).id;
    const main = await store('Main', 'AO1'), annex = await store('Annex', 'AO2');
    const role = (await one(`insert into roles (tenant_id, name, permissions) values ($1,'Owner','["*"]'::jsonb) returning id`, [t])).id;
    const owner = (await one(`insert into employees (tenant_id, name, role_id) values ($1,'Olga',$2) returning id`, [t, role])).id;
    const supplier = (await one(`insert into suppliers (tenant_id, name) values ($1,'Maker') returning id`, [t])).id;
    await c.query(`select ensure_pos_basics($1)`, [t]);
    const items = (await c.query(`insert into items (tenant_id, name, price, cost, track_stock, supplier_id) select $1, 'P' || n, 1000, 400, true, $2 from generate_series(1, $3::int) n returning id`, [t, supplier, MANY])).rows.map((x) => x.id);
    await c.query(`select stock_move($1, $2, i, null, 100000, 'receive', 400, 'delivery', gen_random_uuid(), $3, null) from unnest($4::uuid[]) i`, [t, main, owner, items]);
    const level = async (s, i) => (await one(`select qty from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3`, [t, s, i]))?.qty ?? 0;
    const lib = (f) => code(c, { tenantId: t, employeeId: owner, mode: 'retail' }, f);
    const { sendTransfer, receiveTransfer, askForStock } = lib('lib/stock-between.ts'), { saveBulk, sendBulk, splitBulk } = lib('lib/bulk-orders.ts'), { push } = lib('../till-transfers.ts');
    const who = { tenant: t, employee: owner };
    const line = (i, qty) => ({ item: i, variant: null, qty });
    const send = (lines, more) => (k) => sendTransfer(k, who, { from: main, to: annex, lines, ...more });
    const [p, q] = items;

    let one1 = (await tx(c, send([line(p, 5000)]))).r.id;
    let [x, y] = await both((k) => receiveTransfer(k, who, one1, []), (k) => receiveTransfer(k, who, one1, []));
    check('A1 received by two at once it arrives once', x.r === 0 && y.error === 'not-on-its-way' && (await level(annex, p)) === 5000, JSON.stringify([x, y]));

    const op = { op_id: id(), type: 'transfer.send', payload: { id: id(), store_id: main, to_store_id: annex, lines: [{ item_id: p, variant_id: '', qty: 5000 }] } };
    [x, y] = await both((k) => push(k, t, owner, [op]), (k) => push(k, t, owner, [op]));
    check('A2 a till that sends again before it was answered: it leaves once', x.r?.[0].status === 'applied' && y.r?.[0].status === 'applied' && (await level(main, p)) === 90000, JSON.stringify([x, y]));

    [x, y] = await both(send([line(p, 60000)]), send([line(p, 60000)]));
    check('A3 the last of it goes to one of the two', !!x.r && y.error === `not-enough-stock:${p}:30000` && (await level(main, p)) === 30000, JSON.stringify([x, y]));

    const asked = (await tx(c, (k) => askForStock(k, who, { for: annex, from: main, lines: [line(q, 1000)] }))).r.id;
    [x, y] = await both(send([line(q, 1000)], { request: asked }), send([line(q, 1000)], { request: asked }));
    check('A4 a request is answered once', !!x.r && y.error === 'request-closed' && (await level(main, q)) === 99000, JSON.stringify([x, y]));

    [x, y] = await both(send([line(p, 1000), line(q, 1000)]), send([line(q, 1000), line(p, 1000)]));
    check('A5 the same two products the other way round: both go, neither is stuck', !!x.r && !!y.r && (await level(main, p)) === 28000 && (await level(main, q)) === 97000, JSON.stringify([x, y]));

    const bulk = (await tx(c, async (k) => {
      const o = await saveBulk(k, who, { supplier, deliver: 'one', deliverTo: main, lines: [{ item_id: q, variant_id: null, unit_cost: 400, at: { [annex]: 2000 } }] });
      await sendBulk(k, who, o.id);
      return o;
    })).r.id;
    const share = (k) => splitBulk(k, who, bulk, [{ store: annex, item: q, variant: null, qty: 2000 }], 0);
    [x, y] = await both(share, share);
    check('A6 an order for all branches is shared out once', x.r === 1 && y.error === 'split-changed' && (await level(main, q)) === 95000, JSON.stringify([x, y]));

    const twice = (await tx(c, (k) => saveBulk(k, who, { supplier, deliver: 'each', lines: [{ item_id: q, variant_id: null, unit_cost: 400, at: { [main]: 1000, [annex]: 1000 } }] }))).r.id;
    const go = (k) => sendBulk(k, who, twice);
    [x, y] = await both(go, go);
    const bought = (await one(`select count(*)::int as n from purchase_orders where tenant_id = $1 and bulk_id = $2`, [t, twice])).n;
    check('A7 a draft sent by two at once is ordered once from the supplier', x.r === 2 && y.error === 'not-draft' && bought === 2, JSON.stringify([x, y, bought]));

    // ---- the most lines a form takes ----
    const trip = async () => { const s = Date.now(); for (let n = 0; n < 5; n++) await c.query('select 1'); return (Date.now() - s) / 5; };
    const rtt = await trip();
    const timed = async (fn) => { const s = Date.now(); const got = await tx(c, fn); return { ...got, ms: Date.now() - s }; };
    const big = await timed(send(items.map((i) => line(i, 1000))));
    const got = await timed((k) => receiveTransfer(k, who, big.r.id, []));
    const old = await timed((k) => k.query(`select stock_transfer_send($1,$2,$3,$4,$5::jsonb,null,null)`, [t, owner, main, annex, JSON.stringify(items.map((i) => line(i, 1000)))]));
    console.log(`     ${MANY} lines: sent in ${big.ms} ms, received in ${got.ms} ms (one round trip here is ${Math.round(rtt)} ms; the function of 0163 sends in ${old.ms} ms)`);
    check('B1 five hundred lines go and arrive', got.r === 0 && (await one(`select count(*)::int as n from stock_transfer_lines where transfer_id = $1 and received_qty = 1000`, [big.r?.id])).n === MANY, big.error ?? got.error);
    check('B2 in a time a page can wait', big.ms < 8000 && got.ms < 8000, `${big.ms} ${got.ms}`);
    const off = await one(`select count(*)::int as n from items i where i.tenant_id = $1 and i.stock_qty <> (select coalesce(sum(l.qty), 0) from stock_levels l where l.tenant_id = $1 and l.item_id = i.id)`, [t]);
    check('B3 every product\'s total is the sum of its branches', off.n === 0, String(off.n));
  } finally {
    await devguard.cleanupTenant(c, t);
    await Promise.all([c, a, b].map((k) => k.end()));
  }
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('TEST_FAILED:' + (e.stack || e.message)); process.exit(1); });
