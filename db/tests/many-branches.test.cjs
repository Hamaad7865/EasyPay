// many-branches.test.cjs — an account with twenty branches (docs/superpowers/specs/2026-12-23-many-branches-design.md).
// A shop with 20 branches, a manager and a till in each, a sale made at each. It says that a login that works at one
// branch sees that branch on every page of the back office and nothing of the others; that it changes its own branch
// and nothing of another's, nor what every branch shares; that stock sent is on neither shelf until it is received,
// that what did not arrive is written off, and that the totals are right after all of it; and that a branch asks
// another for stock and is answered.
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/many-branches.test.cjs
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { open, code, text, rowsOf, stats, element } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra));
  if (!cond) failures++;
}
const id = () => crypto.randomUUID();
const op = (type, payload) => ({ op_id: id(), type, payload });
const N = 20;
const two = (n) => String(n).padStart(2, '0');

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  // tried, and taken back when it fails: { rows } or { error }
  const attempt = async (fn) => {
    await c.query('savepoint a');
    try { const r = await fn(); await c.query('release savepoint a'); return r; } catch (e) { await c.query('rollback to savepoint a'); return { error: e.message }; }
  };
  try {
    // ---- the account: 20 branches, added in one go ----
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-many@example.com')`, [admin]);
    const made = (await one(`select platform.create_tenant_of_type($1,'Twenty Shops','Shop01','S01','Olga Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const tid = made.tenant_id, owner = made.employee_id;
    const lib = (f) => code(c, { tenantId: tid, employeeId: owner, mode: 'retail' }, 'lib/' + f + '.ts');
    const { addStores, addLogin, setLoginBranches } = lib('admin-branches'), between = lib('stock-between'), { copyReorder } = lib('restock');
    const list = Array.from({ length: N - 1 }, (_, i) => ({ name: 'Shop' + two(i + 2), code: 'S' + two(i + 2) }));
    let r = await attempt(() => addStores(c, admin, tid, [...list, { name: 'Again', code: 'S05' }]));
    check('A1 a list with a code twice is refused, naming the line', r.error === 'bad-line:20:store-code-taken', JSON.stringify(r.error));
    check('A1 and none of it was added', (await one(`select count(*)::int as n from stores where tenant_id = $1`, [tid])).n === 1);
    r = await attempt(() => addStores(c, admin, tid, list));
    check('A2 nineteen branches are added at once', r === N - 1, r.error);
    const order = (await c.query(`select name from stores where tenant_id = $1 order by created_at, id`, [tid])).rows.map((x) => x.name);
    check('A2 and stay in the order they were typed', order.join() === [...order].sort().join(), order.join());
    // with an address and a phone. This suite's account keeps its twenty, so these are taken back
    await c.query('savepoint addresses');
    r = await attempt(() => addStores(c, admin, tid, [{ name: 'Rose Hill', code: 'RH', address: ' 12, Royal Road\nRose Hill ', phone: '464 1234' }, { name: 'Curepipe', code: 'CPE', address: ' ', phone: '' }]));
    const placed = (await c.query(`select address, phone from stores where tenant_id = $1 and code in ('RH', 'CPE') order by created_at, id`, [tid])).rows;
    check('A2 a branch is added with its address and phone', r === 2 && placed[0].address === '12, Royal Road\nRose Hill' && placed[0].phone === '464 1234', r.error ?? JSON.stringify(placed));
    check('A2 and one with none has none, and prints the business\'s', placed[1]?.address === null && placed[1]?.phone === null, JSON.stringify(placed));
    const on = async (codes) => (await c.query(`select till_platform as p from stores where tenant_id = $1 and code = any($2) order by code`, [tid, codes])).rows.map((x) => x.p).join();
    check('A2 with nothing said, their tills run on Android', (await on(['RH', 'CPE'])) === 'android,android');
    r = await attempt(() => addStores(c, admin, tid, [{ name: 'Moka', code: 'MK' }, { name: 'Vacoas', code: 'VA' }], 'windows'));
    check('A2 or on Windows, all of the list', r === 2 && (await on(['MK', 'VA'])) === 'windows,windows', r.error);
    await c.query('rollback to savepoint addresses');
    r = await attempt(() => addStores(c, id(), tid, [{ name: 'X', code: 'X1' }]));
    check('A3 only by a platform admin', !!r.error, 'no error');
    const shops = (await c.query(`select id, name from stores where tenant_id = $1 order by name`, [tid])).rows;
    const shop = (n) => shops[n - 1].id;
    check('A4 the owner works at every one', (await one(`select count(*)::int as n from employee_stores where employee_id = $1 and deleted_at is null`, [owner])).n === N);
    check('A4 and is limited to none', (await one(`select employee_branches($1) as b`, [owner])).b === null);

    // each branch's manager, made with its login as /admin does, in one statement
    const role = async (name, perms) => (await one(`insert into roles (tenant_id, name, permissions) values ($1,$2,$3::jsonb) returning id`, [tid, name, JSON.stringify(perms)])).id;
    const permsMod = code(c, { tenantId: tid }, 'lib/perms.ts');
    const branchPerms = permsMod.branchManager('retail');
    check('A5 a branch manager\'s role runs a branch and leaves the catalog', ['stock.adjust', 'stock.receive', 'reports.view', 'employees.edit', 'backoffice.access'].every((p) => branchPerms.includes(p)) && !branchPerms.includes('items.edit') && !branchPerms.includes('*'), branchPerms.join());
    const mgrRole = await role('Branch manager', branchPerms);
    // one that may, by its role, do what is the company's: what holds it back is where it works
    const strongRole = await role('Strong manager', [...branchPerms, 'items.edit', 'invoices.manage']);
    const cashier = (await one(`select id from roles where tenant_id = $1 and name = 'Cashier'`, [tid])).id;
    const mgr = [];
    for (let n = 1; n <= N; n++) mgr[n] = await addLogin(c, admin, tid, { name: 'Mgr' + two(n), role: 'Branch manager', userId: id(), store: shop(n) });
    const strong = await addLogin(c, admin, tid, { name: 'Strong Sam', role: 'Strong manager', userId: id(), store: shop(7) });
    const at = (await one(`select employee_branches($1) as b`, [mgr[7]])).b;
    check('A6 a login made for one branch is limited to it', at.length === 1 && at[0] === shop(7), JSON.stringify(at));
    const area = await addLogin(c, admin, tid, { name: 'Area Ann', role: 'Branch manager', userId: id() });
    await setLoginBranches(c, admin, tid, area, [shop(1), shop(2), shop(3)]);
    await c.query('savepoint b');
    await setLoginBranches(c, admin, tid, area, []);
    check('A7 with no branch named a login works at every branch', (await one(`select employee_branches($1) as b`, [area])).b === null);
    await c.query('rollback to savepoint b');

    // ---- products, stock, and one sale at each branch ----
    const prod = async (nm, price, more = '') => (await one(`insert into items (tenant_id, name, price, cost, track_stock, sku) values ($1,$2,$3,$4,true,$5) returning id`, [tid, nm, price, price / 2, nm.toUpperCase().replace(/ /g, '-') + more])).id;
    const soap = await prod('Blue soap', 10000), rice = await prod('Rice bag', 50000);
    const cash = (await one(`select id from payment_types where tenant_id = $1 and name = 'Cash'`, [tid])).id;
    await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
    for (let n = 1; n <= N; n++) {
      // Shop01 holds much, every other branch its number of soaps
      await c.query(`select stock_move($1,$2,$3,null,$4,'opening',5000,null,null,$5,null)`, [tid, shop(n), soap, n === 1 ? 500000 : (n + 1) * 1000, owner]);
      await c.query(`select stock_move($1,$2,$3,null,$4,'opening',25000,null,null,$5,null)`, [tid, shop(n), rice, 10000, owner]);
    }
    const as = async (fn, scope = null, how = 'write') => {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true), set_config('app.${how}_branches', $2, true)`, [tid, scope ? `{${scope.join(',')}}` : '']);
      try { return await fn(); } finally {
        await c.query('RESET ROLE').then(() => c.query(`select set_config('app.read_branches', '', true), set_config('app.write_branches', '', true)`)).catch(() => {});
      }
    };
    const asEmp = (emp, sql, params, scope = null, how = 'write') => as(() => c.query(sql, params), scope, how);
    const by = (employee) => ({ tenant: tid, employee });
    const numbers = [];
    const till = [];
    for (let n = 1; n <= N; n++) {
      till[n] = (await one(`insert into pos_devices (tenant_id, store_id, name, code, last_seen_at) values ($1,$2,$3,'T1', now()) returning id`, [tid, shop(n), 'Till at ' + two(n)])).id;
      const tk = id();
      numbers[n] = `N${two(n)}-T1-000001`;
      const out = (await asEmp(mgr[n], 'select sync_push($1, $2::jsonb) as r', [mgr[n], JSON.stringify([
        op('shift.open', { id: id(), device_id: till[n], opening_float: 0, opened_at: new Date(Date.now() - 600000).toISOString() }),
        op('ticket.create', { id: tk, store_id: shop(n) }),
        op('ticket.add_line', { id: id(), ticket_id: tk, item_id: rice, qty: 1000 }),
        op('receipt.create', { id: id(), ticket_id: tk, store_id: shop(n), device_id: till[n], number: numbers[n], device_seq: 1, device_time: new Date(Date.now() - 1000 * n).toISOString(), payments: [{ payment_type_id: cash, amount: 50000 }] }),
      ])])).rows[0].r;
      if (out.some((o) => o.status !== 'applied')) throw new Error('sale refused: ' + JSON.stringify(out));
    }
    const level = async (n, item) => Number((await one(`select coalesce(sum(qty),0) as q from stock_levels where tenant_id = $1 and store_id = $2 and item_id = $3`, [tid, shop(n), item])).q);
    const total = async (item) => Number((await one(`select stock_qty as q from items where id = $1`, [item])).q);
    const summed = async (item) => Number((await one(`select coalesce(sum(qty),0) as q from stock_levels where tenant_id = $1 and item_id = $2`, [tid, item])).q);
    check('B1 each sale came off its own branch, and the total follows', (await level(7, rice)) === 9000 && (await total(rice)) === N * 9000, `${await level(7, rice)} ${await total(rice)}`);

    // a paper of each kind at two branches, so the pages have something of another branch to give away
    const supplier = (await one(`insert into suppliers (tenant_id, name) values ($1,'Soap maker') returning id`, [tid])).id;
    for (const n of [7, 8]) {
      await c.query(`select delivery_receive($1,$2,$3,$4,null,$5,current_date,$6,null,$7::jsonb)`, [tid, mgr[n], id(), shop(n), supplier, 'INV-OF-' + two(n), JSON.stringify([{ item_id: soap, variant_id: null, qty: 1000, unit_cost: 5000 }])]);
      await c.query(`insert into printers (tenant_id, store_id, name, kind, address) values ($1,$2,$3,'network','10.0.0.1')`, [tid, shop(n), 'Printer of ' + two(n)]).catch(() => {});
    }

    // ---- C: what a branch's manager sees ----
    const base = (emp, scope, more = {}) => ({ tenantId: tid, employeeId: emp, mode: 'retail', premium: true, mra: 'off', branches: true, scope, scopeNames: scope ? shops.filter((s) => scope.includes(s.id)).map((s) => s.name) : [], ...more });
    const see = (ctx, href, sp, more) => attempt(async () => { const html = await open(c, ctx, href, sp ?? {}, more); return { html, says: text(html) }; });
    const m7 = base(mgr[7], [shop(7)]), boss = base(owner, null), ann = base(area, [shop(1), shop(2), shop(3)]);
    // every page of the back office there is, found on the disk, so that a page made later is asked too
    const root = path.join(__dirname, '..', '..', 'web', 'app', 'backoffice');
    const pages = [];
    (function walk(dir) {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (f.isDirectory()) walk(path.join(dir, f.name));
        else if (f.name === 'page.tsx') pages.push(path.relative(path.dirname(root), dir).split(path.sep).join('/'));
      }
    })(root);
    // pages that belong to one paper are asked with that paper below; the other branches' names are these pages' point
    const names = new Set(['backoffice/transfers/new', 'backoffice/transfers/requests/new', 'backoffice/restock']);
    const foreign = (says, also = []) => {
      const own = new Set(['07', ...also]);
      const bad = [];
      for (let n = 1; n <= N; n++) {
        if (own.has(two(n))) continue;
        for (const mark of ['Shop' + two(n), numbers[n], 'Mgr' + two(n), 'Till at ' + two(n), 'Printer of ' + two(n), 'INV-OF-' + two(n)]) if (says.includes(mark)) bad.push(mark);
      }
      return bad;
    };
    const leaks = [], broke = [];
    let seen = 0;
    const months = { from: new Date(Date.now() - 864e5 * 2).toISOString().slice(0, 10), to: new Date(Date.now() + 864e5).toISOString().slice(0, 10) };
    for (const p of pages.filter((x) => !x.includes('['))) {
      for (const sp of [{}, { ...months, days: '7' }]) {
        const q = await see(m7, '/' + p, sp);
        if (q.error) { if (!/^(not found|redirect )/.test(q.error)) broke.push(`${p}: ${q.error}`); continue; }
        seen++;
        const bad = foreign(names.has(p) ? q.says.replace(/Shop\d\d/g, '') : q.html);
        if (bad.length) leaks.push(`${p}: ${bad.slice(0, 4).join(', ')}`);
      }
    }
    check(`C1 every page opens for a branch's manager (${pages.length} pages, ${seen} drawn)`, broke.length === 0 && seen > 60, broke.join(' || '));
    check('C1 and none says anything of another branch', leaks.length === 0, leaks.join(' || '));
    // a cookie that names another branch picks nothing
    const forged = [];
    for (const p of ['reports/sales', 'receipts', 'stock', 'stock-movements', 'pos', 'reports/orders', 'purchase-orders', 'staff']) {
      const q = await see({ ...m7, branch: shop(8) }, '/backoffice/' + p, months);
      if (q.error || foreign(q.html).length) forged.push(p + ' ' + (q.error ?? foreign(q.html).join()));
    }
    check('C2 nor when the browser asks for another branch', forged.length === 0, forged.join(' || '));
    let p = await see(m7, '/backoffice/reports/sales', months);
    check('C3 the sales are the branch\'s own', !p.error && p.says.includes('Rs 500.00') && !p.says.includes('Rs 10,000.00'), p.error || p.says.slice(0, 300));
    p = await see(boss, '/backoffice/reports/sales', months);
    check('C3 and the owner\'s every branch\'s', !p.error && p.says.includes('Rs 10,000.00'), p.error || p.says.slice(0, 300));
    p = await see(m7, '/backoffice/items', {});
    check('C4 a product shows the branch\'s stock, not the company\'s', !p.error && !p.html.includes('&quot;stock_qty&quot;:&quot;' + (await total(soap))) && rowsOf(p.html).some((x) => x.includes('Blue soap') && /\b9\b/.test(x)), p.error || rowsOf(p.html).find((x) => x.includes('Blue soap')));
    p = await see(m7, '/backoffice/items/import', {});
    check('C5 a file of products is not theirs to import', !p.error && p.says.includes('someone who works at every branch'), p.error);
    // Area Ann, over three
    p = await see(ann, '/backoffice/branches', { days: '7' });
    check('C6 someone over three branches compares those three', !p.error && ['Shop01', 'Shop02', 'Shop03'].every((s) => p.says.includes(s)) && foreign(p.html, ['01', '02', '03']).length === 0 && p.says.includes('Rs 1,500.00'), p.error || p.says.slice(0, 300));
    p = await see(boss, '/backoffice/branches', { days: '7' });
    check('C7 the owner has twenty side by side, each with who runs it', !p.error && rowsOf(p.html).length === N + 1 && rowsOf(p.html).some((x) => x.startsWith('Shop12') && x.includes('Mgr12') && x.includes('Rs 500.00')), p.error || rowsOf(p.html).slice(0, 3).join(' || '));
    for (const [route, ctx] of [['alerts', m7], ['counts', m7]]) {
      const res = await attempt(async () => ({ body: JSON.stringify(await (await code(c, ctx, `app/backoffice/${route}/route.ts`).GET(new Request('http://localhost/'))).json()) }));
      check(`C8 the ${route} are the branch's own`, !res.error && foreign(res.body).length === 0, res.error || res.body);
    }
    const found = await attempt(async () => ({ body: JSON.stringify(await (await code(c, m7, 'app/backoffice/search/route.ts').POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ q: numbers[8] }) }))).json()) }));
    check('C9 the search does not find another branch\'s receipt', !found.error && !found.body.includes(numbers[8] + '"'), found.error || found.body);
    // twenty columns do not fit: the owner's Stock on hand folds them into the line
    p = await see(boss, '/backoffice/stock', {});
    check('C10 twenty branches are not twenty columns', !p.error && !p.html.includes('<th class="num">Shop12</th>'), p.error);
    p = await see(boss, '/backoffice/stock', { open: soap });
    check('C10 a line opens onto what each branch holds', !p.error && /per-branch/.test(p.html) && /Shop12<\/span> <strong>13</.test(p.html), p.error || p.html.match(/per-branch.{0,300}/)?.[0]);

    // ---- D: what a branch's manager changes ----
    const as7 = (sql, params, emp = mgr[7]) => attempt(() => asEmp(emp, sql, params, [shop(7)]));
    r = await as7(`select stock_adjust($1,$2,$3,null,1000,'damaged',$4,null)`, [tid, shop(7), soap, mgr[7]]);
    check('D1 their own shelf', !r.error && (await level(7, soap)) === 8000 && (await total(soap)) === (await summed(soap)), r.error);
    r = await as7(`select stock_adjust($1,$2,$3,null,1000,'damaged',$4,null)`, [tid, shop(8), soap, mgr[7]]);
    check('D1 not another branch\'s', r.error === 'other-branch', JSON.stringify(r.error));
    const refused = [
      ['a price', `update items set price = 1 where id = $1`, [soap], 'company-only'],
      ['a product', `insert into items (tenant_id, name, price) values ($1,'New',1)`, [tid], 'company-only'],
      ['a tax', `insert into taxes (tenant_id, name, rate_bp) values ($1,'Mine',100)`, [tid], 'company-only'],
      ['the settings', `update pos_settings set data = data || '{"x":1}' where tenant_id = $1`, [tid], 'company-only'],
      ['a role', `update roles set permissions = '["*"]' where id = $1`, [mgrRole], 'company-only'],
      ['the account', `update tenants set name = 'Mine' where id = $1`, [tid], 'company-only'],
      ['another branch\'s till', `update pos_devices set name = 'Mine' where id = $1`, [till[8]], 'other-branch'],
      ['another branch\'s manager', `update employees set pin_hash = 'x' where id = $1`, [mgr[8]], 'other-branch'],
      ['the owner', `update employees set pin_hash = 'x' where id = $1`, [owner], 'company-only'],
      ['their own role into the owner\'s', `update employees set role_id = (select id from roles where tenant_id = $1 and permissions ? '*' limit 1) where id = $2`, [tid, mgr[7]], 'company-only'],
      ['where they work', `insert into employee_stores (tenant_id, employee_id, store_id) values ($1,$2,$3)`, [tid, mgr[7], shop(8)], 'other-branch'],
    ];
    for (const [what, sql, params, why] of refused) {
      r = await as7(sql, params, strong);
      check(`D2 refused: ${what}`, r.error === why, JSON.stringify(r.error ?? 'let through'));
    }
    r = await as7(`update pos_devices set name = 'Front till' where id = $1`, [till[7]]);
    check('D3 their own till is theirs to name', !r.error, r.error);
    r = await as7(`select delivery_receive($1,$2,$3,$4,null,null,current_date,null,null,$5::jsonb)`, [tid, mgr[7], id(), shop(7), JSON.stringify([{ item_id: soap, variant_id: null, qty: 2000, unit_cost: 6000 }])]);
    check('D4 a delivery at their branch, which moves the product\'s own total and cost', !r.error && (await level(7, soap)) === 10000 && (await total(soap)) === (await summed(soap)), r.error);
    const cid = await as7(`select count_start($1,$2,$3,'all',null) as r`, [tid, mgr[7], shop(7)]);
    if (cid.error && !/function count_start/.test(cid.error)) check('D5 a count at their branch', false, cid.error);
    // a till is not held to it: its sync says nothing of branches
    r = await attempt(() => asEmp(mgr[8], `select count(*)::int as n from receipts where tenant_id = $1`, [tid]));
    check('D6 a till\'s transaction reads as it always did', r.rows?.[0]?.n === N, r.error);

    // ---- the Staff page's own forms ----
    const act = async (ctx, action, fields) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.append(k, v);
      const fn = await element(c, ctx, '/backoffice/staff', action);
      if (!fn) return 'no such form';
      const got = await attempt(async () => { await fn(f); return {}; });
      return decodeURIComponent((got.error ?? '').replace(/^redirect [^?]*\?/, ''));
    };
    // (a redirect is thrown, which takes the change back with it; so what was said is what is read here)
    let said = await act(m7, 'addStaff', { name: 'Zoe', role: cashier, pin: '4321' });
    check('E1 a manager adds staff at their branch', said.startsWith('notice=Zoe added'), said);
    said = await act(m7, 'addStaff', { name: 'Zoe', role: cashier, pin: '4321', at: shop(8) });
    check('E1 and not at another', said.startsWith('error=Pick the branch'), said);
    said = await act(m7, 'addStaff', { name: 'Zoe', role: strongRole, pin: '4321' });
    check('E2 nor with a role that may do more than theirs', said.startsWith('error=That role may do more'), said);
    said = await act(m7, 'setPin', { id: mgr[8], pin: '4321' });
    check('E3 another branch\'s PIN is not theirs', said.startsWith('error=They work at a branch'), said);
    said = await act(m7, 'setPin', { id: strong, pin: '4321' });
    check('E3 nor the PIN of someone who may do more, at their own branch', said.startsWith('error=They work at a branch'), said);
    said = await act(boss, 'setRole', { id: owner, role: cashier });
    check('E4 nobody changes their own role', said.startsWith('error=Your own role'), said);
    said = await act(boss, 'setRole', { id: mgr[8], role: cashier });
    check('E5 the owner makes a manager a cashier', said.startsWith('notice=Mgr08 is now Cashier'), said);

    // ---- F: stock on its way ----
    const send = (emp, scope, from, to, lines, request = null) => attempt(() => as(() => between.sendTransfer(c, by(emp), { from, to, lines, note: 'by van', request }), scope));
    const wasTotal = await total(soap);
    r = await send(mgr[7], [shop(7)], shop(7), shop(9), [{ item: soap, variant: null, qty: 4000 }, { item: rice, variant: null, qty: 2000 }]);
    const t1 = r.id;
    check('F1 a manager sends to a branch they do not work at', !!t1 && (await level(7, soap)) === 6000 && (await level(9, soap)) === 10000, r.error);
    check('F1 on its way it is on neither shelf, and the total says so', (await total(soap)) === wasTotal - 4000 && (await total(soap)) === (await summed(soap)));
    r = await send(mgr[7], [shop(7)], shop(8), shop(9), [{ item: soap, variant: null, qty: 1000 }]);
    check('F2 not from a branch they do not work at', r.error === 'other-branch', r.error);
    r = await send(mgr[7], [shop(7)], shop(7), shop(9), [{ item: soap, variant: null, qty: 7000 }]);
    check('F2 not more than is there', r.error === `not-enough-stock:${soap}:6000`, r.error);
    const lines = (await c.query(`select id, item_id from stock_transfer_lines where transfer_id = $1`, [t1])).rows;
    const lineOf = (item) => lines.find((l) => l.item_id === item).id;
    const receive = (emp, scope, t, got = []) => attempt(async () => ({ short: await as(() => between.receiveTransfer(c, by(emp), t, got), scope) }));
    r = await receive(mgr[7], [shop(7)], t1);
    check('F3 the sender cannot receive it', r.error === 'other-branch', r.error);
    r = await receive(mgr[9], [shop(9)], t1, [{ line: lineOf(soap), qty: 5000 }]);
    check('F3 nor can more arrive than was sent', r.error === 'bad-quantity', r.error);
    const m9 = base(mgr[9], [shop(9)]);
    p = await see(m9, '/backoffice/transfers', {});
    check('F4 the other branch sees it on its way', !p.error && p.says.includes('On its way') && p.html.includes('>Receive<') && p.says.includes('Shop07'), p.error || p.says.slice(0, 300));
    p = await see(m9, '/backoffice/transfers/' + t1, {}, { params: { id: t1 }, file: 'backoffice/transfers/[id]' });
    check('F4 and says there what arrived', !p.error && p.html.includes('name="got_' + lineOf(soap)), p.error || p.says.slice(0, 200));
    p = await see(base(mgr[10], [shop(10)]), '/backoffice/transfers/' + t1, {}, { params: { id: t1 }, file: 'backoffice/transfers/[id]' });
    check('F4 a third branch does not know of it', p.error === 'not found', p.error || 'shown');
    r = await receive(mgr[9], [shop(9)], t1, [{ line: lineOf(soap), qty: 3000 }]);
    check('F5 one is missing: three on the shelf, the rice whole', r.short === 1 && (await level(9, soap)) === 13000 && (await level(9, rice)) === 11000, r.error || `${await level(9, soap)} ${await level(9, rice)}`);
    const lost = (await c.query(`select qty, store_id, reason from stock_movements where ref_type = 'transfer_short' and ref_id = $1`, [t1])).rows;
    check('F5 the missing one is written off as lost, where it was to arrive', lost.length === 1 && lost[0].qty === -1000 && lost[0].reason === 'lost' && lost[0].store_id === shop(9), JSON.stringify(lost));
    check('F5 and the total is one fewer', (await total(soap)) === wasTotal - 1000 && (await total(soap)) === (await summed(soap)), String(await total(soap)));
    r = await receive(mgr[9], [shop(9)], t1);
    check('F6 it is received once', r.error === 'not-on-its-way', r.error);
    r = await attempt(() => asEmp(owner, `update stock_transfers set note = 'changed' where id = $1`, [t1]));
    check('F6 and is a record after', !!r.error, 'changed');
    r = await send(mgr[7], [shop(7)], shop(7), shop(9), [{ item: soap, variant: null, qty: 2000 }]);
    const t2 = r.id;
    r = await attempt(async () => { await as(() => between.cancelTransfer(c, by(mgr[9]), t2), [shop(9)]); return {}; });
    check('F7 the receiver cannot call it back', r.error === 'other-branch', r.error);
    r = await attempt(async () => { await as(() => between.cancelTransfer(c, by(mgr[7]), t2), [shop(7)]); return {}; });
    check('F7 the sender can, and it is on their shelf again', !r.error && (await level(7, soap)) === 6000 && (await total(soap)) === (await summed(soap)), r.error || String(await level(7, soap)));
    p = await see(m9, '/backoffice/stock-movements', {});
    check('F8 the movements name the transfer', !p.error && p.says.includes('sent and did not arrive') && p.says.includes('T-0001'), p.error || p.says.slice(0, 400));

    // ---- G: a branch asks another ----
    const ask = (emp, scope, forStore, from, ls) => attempt(() => as(() => between.askForStock(c, by(emp), { for: forStore, from, lines: ls, note: 'for Saturday' }), scope));
    r = await ask(mgr[7], [shop(7)], shop(7), shop(1), [{ item: soap, variant: null, qty: 20000 }]);
    const q1 = r.id;
    check('G1 a branch asks another; nothing moves', !!q1 && (await level(1, soap)) === 500000 && (await one(`select number from stock_requests where id = $1`, [q1])).number === 'R-0001', r.error);
    r = await ask(mgr[7], [shop(7)], shop(8), shop(1), [{ item: soap, variant: null, qty: 1000 }]);
    check('G1 only for themselves', r.error === 'other-branch', r.error);
    p = await see(m7, '/backoffice/transfers/requests/new', {});
    check('G2 the form knows how many the others have, and never at what cost', !p.error && p.says.includes('Shop01') && !/avg_cost/.test(p.html), p.error);
    const m1 = base(mgr[1], [shop(1)]);
    p = await see(m1, '/backoffice/transfers', {});
    check('G3 the branch asked has it to answer', !p.error && p.html.includes('>Answer<') && p.says.includes('R-0001'), p.error || p.says.slice(0, 300));
    p = await see(m1, '/backoffice/transfers/requests/' + q1, {}, { params: { id: q1 }, file: 'backoffice/transfers/requests/[id]' });
    check('G3 with what both hold, and the two answers', !p.error && p.says.includes('500') && p.html.includes('new?request=' + q1) && p.says.includes('Decline'), p.error || p.says.slice(0, 300));
    p = await see(m1, '/backoffice/transfers/new', { request: q1 });
    check('G4 the transfer starts from what was asked', !p.error && p.html.includes('value="20"') && p.html.includes(`name="request" value="${q1}"`), p.error || p.says.slice(0, 300));
    r = await send(mgr[1], [shop(1)], shop(1), shop(8), [{ item: soap, variant: null, qty: 1000 }], q1);
    check('G5 it answers the branch that asked, and no other', r.error === 'request-other-branch', r.error);
    r = await send(mgr[1], [shop(1)], shop(1), shop(7), [{ item: soap, variant: null, qty: 15000 }], q1);
    const q = await one(`select status, transfer_id from stock_requests where id = $1`, [q1]);
    check('G5 sent: the request is answered by the transfer', !r.error && q.status === 'sent' && q.transfer_id === r.id, r.error || JSON.stringify(q));
    r = await ask(mgr[7], [shop(7)], shop(7), shop(2), [{ item: soap, variant: null, qty: 1000 }]);
    const q2 = r.id;
    const close = (emp, scope, how) => attempt(async () => { await as(() => between.closeRequest(c, by(emp), q2, how, 'we need it'), scope); return {}; });
    r = await close(mgr[7], [shop(7)], 'declined');
    check('G6 who asked cannot decline for the other', r.error === 'other-branch', r.error);
    r = await close(mgr[2], [shop(2)], 'declined');
    p = await see(m7, '/backoffice/transfers/requests/' + q2, {}, { params: { id: q2 }, file: 'backoffice/transfers/requests/[id]' });
    check('G6 declined, and who asked reads why', !r.error && !p.error && p.says.includes('Declined') && p.says.includes('we need it'), r.error || p.error);
    r = await close(mgr[2], [shop(2)], 'declined');
    check('G6 once', r.error === 'request-closed', r.error);

    // ---- H: reorder levels, and Restock branches ----
    await c.query(`select stock_set_reorder($1,$2,$3,5000,null)`, [tid, shop(1), soap]);
    const others = shops.slice(1).map((s) => s.id);
    r = await attempt(async () => ({ n: await as(() => copyReorder(c, by(owner), shop(1), others)) }));
    check('H1 one branch\'s reorder levels given to nineteen', r.n === N - 1, r.error || JSON.stringify(r));
    check('H1 and no quantity moved with them', (await total(soap)) === (await summed(soap)));
    r = await attempt(async () => ({ n: await as(() => copyReorder(c, by(strong), shop(1), [shop(8)]), [shop(7)]) }));
    check('H1 not to another branch by a branch\'s manager', r.error === 'other-branch', r.error ?? 'let through');
    // Shop02 to Shop04 hold 3, 4 and 5: at 5 or fewer, low
    p = await see(boss, '/backoffice/restock', {});
    check('H2 the low branches are sent to from the one with most', !p.error && ['Shop02', 'Shop03', 'Shop04'].every((s) => p.says.includes('Shop01 to ' + s)) && !p.says.includes('to Shop05'), p.error || p.says.slice(0, 500));
    check('H2 each opens a transfer already filled in', p.html?.includes(`new?fill=${shop(1)}:${shop(2)}`), '');
    p = await see(boss, '/backoffice/transfers/new', { fill: `${shop(1)}:${shop(2)}` });
    check('H3 with what brings the branch to its level', !p.error && p.html.includes('value="2"') && p.says.includes('Restock branches suggests'), p.error || p.says.slice(0, 300));
    p = await see(base(mgr[3], [shop(3)]), '/backoffice/restock', {});
    check('H4 a low branch\'s manager is offered to ask', !p.error && p.says.includes('Ask Shop01') && !p.says.includes('to Shop02'), p.error || p.says.slice(0, 300));
    r = await ask(mgr[3], [shop(3)], shop(3), shop(1), [{ item: soap, variant: null, qty: 2000 }]);
    p = await see(base(mgr[3], [shop(3)]), '/backoffice/restock', {});
    check('H5 once asked it is not suggested again', !r.error && !p.error && !p.says.includes('Shop01 to Shop03'), r.error || p.error || p.says.slice(0, 300));

    // ---- J: the same through the pages' own forms ----
    const posted = async (ctx, href, action, fields, more) => {
      const fn = await element(c, ctx, href, action, more);
      if (!fn) return 'no such form';
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.append(k, v);
      return fn(f).then(() => '', (e) => decodeURIComponent(e.message).replace(/^redirect /, ''));
    };
    const T = '/backoffice/transfers', paper = (x) => ({ params: { id: x }, file: 'backoffice/transfers/[id]' }), wanted = (x) => ({ params: { id: x }, file: 'backoffice/transfers/requests/[id]' });
    const papers = (q) => JSON.stringify([{ item: soap, variant: null, qty: q }]);
    let to = await posted(m7, T + '/new', 'send', { from: shop(7), to: shop(9), how: 'way', note: 'on the van', lines_ok: '1', lines: papers(2000) });
    const t3 = to.split('/').pop(), had = await level(9, soap);
    check('J1 the form sends, and opens the note', (await one(`select status, note from stock_transfers where id::text = $1`, [t3]))?.note === 'on the van', to);
    to = await posted(m7, T + '/new', 'send', { from: shop(7), to: shop(9), how: 'way', lines_ok: '1', lines: papers(900000) });
    check('J1 more than is there is refused in words', /err=Only \d+ of Blue soap are at Shop07\. Nothing was sent\./.test(to), to);
    const got = (await one(`select id from stock_transfer_lines where transfer_id::text = $1`, [t3]))?.id;
    to = await posted(m9, T + '/' + t3, 'receive', { id: t3, ['got_' + got]: '1' }, paper(t3));
    check('J2 the form receives, one missing', /ok=Received\. What did not arrive is written off as lost, on 1 line/.test(to) && (await level(9, soap)) === had + 1000, to);
    to = await posted(m7, T + '/new', 'send', { from: shop(7), to: shop(9), how: 'way', lines_ok: '1', lines: papers(1000) });
    const t4 = to.split('/').pop();
    to = await posted(m7, T + '/' + t4, 'callBack', { id: t4 }, paper(t4));
    check('J3 the form calls one back', /ok=Called back/.test(to) && (await one(`select status from stock_transfers where id::text = $1`, [t4])).status === 'cancelled', to);
    to = await posted(m7, T + '/requests/new', 'ask', { to: shop(7), from: shop(2), lines_ok: '1', lines: papers(1000) });
    const q3 = to.split('/').pop();
    check('J4 the form asks', (await one(`select status from stock_requests where id::text = $1`, [q3]))?.status === 'open', to);
    to = await posted(m7, T + '/requests/' + q3, 'close', { id: q3, how: 'cancelled', why: '' }, wanted(q3));
    check('J4 and takes it back', /ok=Taken back/.test(to), to);
    await c.query(`select stock_set_reorder($1,$2,$3,7000,null)`, [tid, shop(1), soap]);
    to = await posted(boss, '/backoffice/restock', 'copyLevels', { from: shop(1), to: shop(5) });
    check('J5 the form copies reorder levels', /1 reorder level set/.test(to), to);

    // ---- I: a transfer in one step still works, and both ends of everything add up ----
    r = await attempt(() => asEmp(owner, `select stock_transfer($1,$2,$3,$4,$5::jsonb,null) as id`, [tid, owner, shop(1), shop(2), JSON.stringify([{ item: soap, variant: null, qty: 1000 }])]));
    check('I1 the owner still moves stock in one step', !r.error && (await one(`select status from stock_transfers where id = $1`, [r.rows[0].id])).status === 'received', r.error);
    for (const item of [soap, rice]) check('I2 every product\'s total is the sum of its branches', (await total(item)) === (await summed(item)), `${await total(item)} ${await summed(item)}`);
    await c.query(`select set_config('app.purge_tenant', '', true)`);
    r = await attempt(() => c.query(`select platform.add_store($1,$2,'Shop21','S21') as s`, [admin, tid]));
    check('I3 a 21st branch: the owner works there, a branch\'s manager does not', (await one(`select employee_branches($1) as b`, [mgr[7]])).b.length === 1 && (await one(`select employee_branches($1) as b`, [owner])).b === null, r.error);
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.end();
  }
  console.log(failures === 0 ? 'MANY BRANCHES PASS' : `MANY BRANCHES FAIL (${failures})`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('TEST_FAILED:' + (e.stack || e.message)); process.exit(1); });
