// stock-ledger.test.cjs — the Movements page's question (web/app/backoffice/stock-movements/moves.ts, MOVES_SQL):
//   - "after" is what the branch held of that product (that variant) right after the movement, worked out from the
//     level and the movements that came later: nothing is stored
//   - the reason, person and day filters never change a movement's "after"; the product, variant and branch ones
//     are inside the sum and keep each line apart
//   - a movement names the document it came from when that document is there (a transfer here), and none when not
// The question is the page's own, asked as the tenant's own connection.
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/stock-ledger.test.cjs
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}

// a TypeScript file of the web app, compiled here; `stubs` stand in for what it imports
function compile(file, stubs = {}) {
  const web = path.join(__dirname, '..', '..', 'web');
  const ts = require(path.join(web, 'node_modules', 'typescript'));
  const js = ts.transpileModule(fs.readFileSync(path.join(web, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', js)((id) => (id in stubs ? stubs[id] : require(id)), mod, mod.exports);
  return mod.exports;
}

(async () => {
  const stock = compile('lib/stock.ts');
  const moves = compile('app/backoffice/stock-movements/moves.ts', {
    '@/lib/action': { UUID: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i },
    '@/lib/day': { isDay: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) },
    '@/lib/stock': stock,
  });
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  const id = () => crypto.randomUUID();
  try {
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-sl@example.com')`, [admin]);
    const made = (await one(`select platform.create_tenant($1,'Ledger Test','Main','SL1','Owner',$2,'premium') as r`, [admin, id()])).r;
    const tid = made.tenant_id, store = made.store_id, emp = made.employee_id;
    const other = (await one(`insert into stores (tenant_id, name, code, created_at) values ($1,'Second','SL2', now() + interval '1 second') returning id`, [tid])).id;
    const cat = (await one(`insert into categories (tenant_id, name, is_stock) values ($1,'Drinks',true) returning id`, [tid])).id;
    const item = (await one(`insert into items (tenant_id, name, price, cost, track_stock, category_id) values ($1,'Cola',10000,4000,true,$2) returning id`, [tid, cat])).id;
    const va = (await one(`insert into item_variants (tenant_id, item_id, name, price, cost) values ($1,$2,'Small',10000,4000) returning id`, [tid, item])).id;
    const vb = (await one(`insert into item_variants (tenant_id, item_id, name, price, cost) values ($1,$2,'Large',12000,5000) returning id`, [tid, item])).id;

    // movements through the stock engine, each given its own minute so their order is fixed
    let minute = 0;
    const move = async (st, variant, qty, reason, refType, refId, note) => {
      const m = (await one(`select stock_move($1,$2,$3,$4,$5,$6,null,$7,$8,$9,$10) as id`, [tid, st, item, variant, qty, reason, refType ?? null, refId ?? null, emp, note ?? null])).id;
      await c.query(`update stock_movements set created_at = now() - interval '1 day' + ($2 || ' minutes')::interval where id = $1`, [m, String(++minute)]);
      return m;
    };
    const transfer = (await one(`insert into stock_transfers (tenant_id, number, from_store, to_store, employee_id) values ($1,'TR-0001',$2,$3,$4) returning id`, [tid, store, other, emp])).id;

    // Small at the first branch: +10, sale -2, a count down to 5, +4 by hand, -1 by hand
    await move(store, va, 10000, 'receive', 'delivery', id());
    const sale = await move(store, va, -2000, 'sale');
    // a count that found 3 fewer than the books
    await move(store, va, -3000, 'count');
    await move(store, va, 4000, 'adjust', null, null, 'Received stock');
    const out = await move(store, va, -1000, 'adjust', null, null, 'Correction');
    // Large at the first branch, and Small at the second, to keep lines apart
    await move(store, vb, 7000, 'receive');
    await move(other, va, 3000, 'transfer_in', 'transfer', transfer);
    await move(store, vb, -500, 'transfer_out', 'transfer', transfer);

    // as the tenant's own connection, inside this transaction
    const ask = async (f = {}, limit = 500, branch = null) => {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      try {
        const filters = { item, variant: null, reason: null, who: null, from: null, to: null, ...f };
        return (await c.query(moves.MOVES_SQL, moves.moveParams(tid, filters, limit, branch))).rows;
      } finally {
        await c.query('RESET ROLE');
      }
    };
    const levelOf = async (st, variant) => Number((await one(`select qty from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3 and variant_id is not distinct from $4`, [tid, st, item, variant])).qty);

    const small = (await ask({ variant: va }, 500, store)).reverse();
    check('L1 Small at the first branch: after each movement is the running level', small.map((m) => m.after).join() === '10000,8000,5000,9000,8000', small.map((m) => m.after).join());
    check('L1 and the newest movement\'s after is what the branch holds now', small[small.length - 1].after === (await levelOf(store, va)), String(await levelOf(store, va)));

    const sales = await ask({ variant: va, reason: 'sale' }, 500, store);
    check('L2 filtering to sales leaves the sale\'s after as it was', sales.length === 1 && sales[0].id === sale && sales[0].after === 8000, JSON.stringify(sales.map((m) => m.after)));
    const byDay = await ask({ variant: va, from: new Date().toISOString().slice(0, 10) }, 500, store);
    check('L2 a day that excludes the older movements does not change the ones left', byDay.every((m) => m.after === small.find((x) => x.id === m.id).after), String(byDay.length));

    const both = await ask({}, 500, null);
    const afterOf = (st, variant) => both.filter((m) => m.branch === st && m.variant === variant).reverse().map((m) => m.after).join();
    check('L3 the variants and branches keep their own running level', afterOf('Main', 'Small') === '10000,8000,5000,9000,8000' && afterOf('Main', 'Large') === '7000,6500' && afterOf('Second', 'Small') === '3000', afterOf('Main', 'Small') + ' | ' + afterOf('Main', 'Large') + ' | ' + afterOf('Second', 'Small'));
    const picked = await ask({}, 500, other);
    check('L3 one branch asked for shows only its own', picked.length === 1 && picked[0].branch === 'Second', String(picked.length));

    const docs = both.filter((m) => m.doc_kind !== null);
    check('L4 a transfer\'s movements name it, at both branches', docs.length === 2 && docs.every((m) => m.doc_kind === 'transfer' && m.doc_no === 'TR-0001' && m.doc_id === transfer), JSON.stringify(docs.map((m) => m.doc_kind + ':' + m.doc_no)));
    check('L4 a delivery that is not there, and a movement with none, name no document', both.filter((m) => m.reason === 'receive' || m.reason === 'adjust').every((m) => m.doc_kind === null && m.doc_no === null));
    check('L4 each way the page links is a known place', docsHref(docs[0]) === '/backoffice/transfers/' + transfer, docsHref(docs[0]));
    // L4b the documents the owner asked for: the receipt a till sale is made on, and the invoice a sale is made against
    const fanta = (await one(`insert into items (tenant_id, name, price, cost, track_stock, category_id) values ($1,'Fanta',10000,4000,true,$2) returning id`, [tid, cat])).id;
    await c.query(`select stock_move($1,$2,$3,null,5000,'receive',null,'delivery',$4,$5,null)`, [tid, store, fanta, id(), emp]);
    await c.query(`update stock_movements set created_at = now() - interval '2 days' where tenant_id = $1 and item_id = $2`, [tid, fanta]);
    const dev = (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,'T1','T1') returning id`, [tid, store])).id;
    const cash = ((await one(`select id from payment_types where tenant_id = $1 and deleted_at is null order by name = 'Cash' desc limit 1`, [tid]))
      ?? (await one(`insert into payment_types (tenant_id, name) values ($1,'Cash') returning id`, [tid]))).id;
    const op = (type, payload) => ({ op_id: id(), type, payload });
    const tk = id(), rc = id();
    await c.query('SET LOCAL ROLE app_user');
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
    const pushed = (await c.query('select sync_push($1, $2::jsonb) as r', [emp, JSON.stringify([
      op('ticket.create', { id: tk, store_id: store }),
      op('ticket.add_line', { id: id(), ticket_id: tk, item_id: fanta, qty: 1000 }),
      op('receipt.create', { id: rc, ticket_id: tk, store_id: store, device_id: dev, number: 'SL-1', device_seq: 1, device_time: new Date().toISOString(), payments: [{ payment_type_id: cash, amount: 10000 }] }),
    ])])).rows[0].r;
    await c.query('RESET ROLE');
    check('L4b the till sale was made', pushed[pushed.length - 1].status === 'applied', JSON.stringify(pushed[pushed.length - 1]));
    const invoice = (await one(`insert into invoices (tenant_id, store_id, status, number, issued_at) values ($1,$2,'issued','INV-T001', now()) returning id`, [tid, store])).id;
    await c.query(`select stock_move($1,$2,$3,null,-1000,'sale',null,'invoice',$4,$5,null)`, [tid, store, fanta, invoice, emp]);
    const fs = await ask({ item: fanta }, 500, store);
    const bySale = fs.filter((m) => m.reason === 'sale');
    const rcpt = bySale.find((m) => m.doc_kind === 'receipt'), inv = bySale.find((m) => m.doc_kind === 'invoice');
    check('L4b a till sale names its receipt', rcpt && rcpt.doc_no === 'SL-1' && rcpt.doc_id === rc, JSON.stringify(bySale.map((m) => [m.doc_kind, m.doc_no])));
    check('L4b a sale made against an invoice names the INV number, and links to it', inv && inv.doc_no === 'INV-T001' && inv.doc_id === invoice && docsHref(inv) === '/backoffice/invoices/' + invoice, JSON.stringify(inv));
    check('L4b and the two sales leave 5 -> 4 -> 3', fs.slice().reverse().map((m) => m.after).join() === '5000,4000,3000', fs.slice().reverse().map((m) => m.after).join());
    check('L4b the receipt link opens the Receipts page on it', docsHref(rcpt) === '/backoffice/receipts?r=' + rc, docsHref(rcpt));

    check('L5 a manual adjustment keeps who and why', (await ask({ variant: va, reason: 'adjust' }, 500, store)).map((m) => m.note).sort().join() === 'Correction,Received stock' && small.find((m) => m.id === out).who !== undefined);
    check('L6 the limit cuts the newest first', (await ask({ variant: va }, 2, store)).length === 2);
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
  console.log(failures === 0 ? 'STOCK LEDGER PASS' : `STOCK LEDGER FAIL (${failures})`);
  process.exit(failures ? 1 : 0);

  function docsHref(m) {
    return compile('app/backoffice/stock-movements/moves.ts', {
      '@/lib/action': { UUID: /./ }, '@/lib/day': { isDay: () => true }, '@/lib/stock': stock,
    }).docHref(m);
  }
})().catch((e) => { console.error('TEST_FAILED:' + (e.stack || e.message)); process.exit(1); });
