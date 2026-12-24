// report-tills.test.cjs — a report for one till, or for all of them (web/lib/tills.ts).
// A shop with two branches: Main with a Counter, a Back till and an Old one since removed, and Quay with a Counter of
// its own. Each till sells its own amount, so a figure says which tills are in it. It says that every report counts
// the picked till alone, that the tills add up to All tills, that a till of another branch or another account reads as
// All tills, and that a login limited to a branch is offered that branch's tills only.
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/report-tills.test.cjs      (TILLS_DUMP=<folder> writes the pages there as HTML)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { open, code, text, rowsOf, stats } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (!cond && extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}
const op = (type, payload) => ({ op_id: crypto.randomUUID(), type, payload });
const id = () => crypto.randomUUID();

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  try {
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-rt@example.com')`, [admin]);
    const made = (await one(`select platform.create_tenant_of_type($1,'Two Shops','Main','RT1','Olga Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const tid = made.tenant_id, main = made.store_id, owner = made.employee_id;
    const quay = (await one(`select platform.add_store($1,$2,'Quay','QY') as s`, [admin, tid])).s;
    // branches are listed in the order they were made, and these two are made in one moment
    await c.query(`update stores set created_at = created_at + interval '1 minute' where id = $1`, [quay]);
    await c.query(`select platform.set_tenant_features($1, $2, array['deposits','accounts'])`, [admin, tid]);
    const push = async (ops) => {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      try {
        const out = (await c.query('select sync_push($1, $2::jsonb) as r', [owner, JSON.stringify(ops)])).rows[0].r;
        const bad = out.filter((o) => o.status !== 'applied');
        if (bad.length) throw new Error('the server refused ' + JSON.stringify(bad));
      } finally { await c.query('RESET ROLE'); }
    };
    const device = async (tenant, store, name, till) => (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,$3,$4) returning id`, [tenant, store, name, till])).id;
    const T = { counter: await device(tid, main, 'Counter', 'T1'), back: await device(tid, main, 'Back till', 'T2'), old: await device(tid, main, 'Old till', 'T3'), quay: await device(tid, quay, 'Quay till', 'T1') };
    const bare = await device(tid, main, 'Never used', 'T9');
    const storeOf = { counter: main, back: main, old: main, quay };
    const cash = (await one(`select id from payment_types where tenant_id = $1 and name = 'Cash'`, [tid])).id;
    const acct = (await one(`select id from payment_types where tenant_id = $1 and kind = 'account' and deleted_at is null`, [tid])).id;
    const vat = (await one(`select id from taxes where tenant_id = $1 and name = 'VAT'`, [tid])).id;
    const item = async (nm, price) => {
      const it = (await one(`insert into items (tenant_id, name, price) values ($1,$2,$3) returning id`, [tid, nm, price])).id;
      await c.query(`insert into item_taxes (tenant_id, item_id, tax_id) values ($1,$2,$3)`, [tid, it, vat]);
      return it;
    };
    // Rs 1, 20, 300 and 4,000: any sum of them says which are in it
    const price = { counter: 100, back: 2000, old: 30000, quay: 400000 };
    const goods = { counter: await item('Pin', 100), back: await item('Mug', 2000), old: await item('Lamp', 30000), quay: await item('Sofa', 400000) };
    const at = (secsAgo) => new Date(Date.now() - secsAgo * 1000).toISOString();
    let seq = 0;
    const sale = async (till, pay, customer) => {
      const tk = id(), rc = id(), ln = id();
      seq++;
      await push([
        op('ticket.create', { id: tk, store_id: storeOf[till] }),
        ...(customer ? [op('ticket.update_meta', { ticket_id: tk, customer_id: customer })] : []),
        op('ticket.add_line', { id: ln, ticket_id: tk, item_id: goods[till], qty: 1000 }),
        op('receipt.create', { id: rc, ticket_id: tk, store_id: storeOf[till], device_id: T[till], number: `RT-${till}-${seq}`, device_seq: seq, device_time: at(300 - seq), payments: [{ payment_type_id: pay ?? cash, amount: price[till] }] }),
      ]);
      return { rc, ln };
    };
    for (const t of Object.keys(T)) await push([op('shift.open', { id: id(), device_id: T[t], opening_float: 0, opened_at: at(600) })]);
    for (const t of Object.keys(T)) await sale(t);
    // the Back till closed its day, the others are open
    const back = await one(`select id from shifts where device_id = $1`, [T.back]);
    await push([op('shift.close', { id: back.id, counted_cash: 2000, closed_at: at(120) }), op('day.close', { id: id(), store_id: main, device_id: T.back, closed_at: at(119) })]);
    // the Old till went, with what it sold; Never used went too
    await c.query(`update pos_devices set deleted_at = now() where id = any($1::uuid[])`, [[T.old, bare]]);
    // Asha clocks in at the Counter and out at the Back till
    for (const [kind, till, ago] of [['in', 'counter', 7200], ['out', 'back', 60]])
      await c.query(`insert into timeclock_punches (tenant_id, store_id, device_id, employee_id, kind, device_time) values ($1,$2,$3,$4,$5,$6)`, [tid, main, T[till], owner, kind, at(ago)]);

    // another account, whose till nobody here may name
    const other = (await one(`select platform.create_tenant_of_type($1,'Next Door','Main','RT2','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const theirs = await device(other.tenant_id, other.store_id, 'Their till', 'T1');

    const ctx = { tenantId: tid, employeeId: owner, mode: 'retail', premium: true, mra: 'off' };
    let n = 0;
    const see = async (href, sp = {}, who = ctx) => {
      await c.query('SAVEPOINT pg');
      try {
        const html = await open(c, who, href, sp);
        await c.query('RELEASE SAVEPOINT pg');
        if (process.env.TILLS_DUMP) fs.writeFileSync(path.join(process.env.TILLS_DUMP, `${String(++n).padStart(2, '0')}${href.replace(/\W+/g, '-')}.html`), html);
        return { html, says: text(html) };
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT pg');
        return { html: '', says: '', error: (e && e.message) || String(e) };
      }
    };
    const d = await one(`select (now() at time zone timezone - interval '1 day')::date::text as from, (now() at time zone timezone)::date::text as to from stores where id = $1`, [main]);
    const days = { from: d.from, to: d.to };
    const R = '/backoffice/reports/', I = '/backoffice/insights/';
    const stat = (p, label) => stats(p.html).find((s) => s.startsWith(label + ':'))?.slice(label.length + 2);
    // what the till picker says (nothing: it is not drawn), and the tills it offers
    const said = (p) => p.html.match(/data-till="([^"]*)"/)?.[1] ?? null;
    const offered = (p) => [...(p.html.match(/data-till-picker.*?<\/select>/)?.[0] ?? '').matchAll(/<option[^>]*>(.*?)<\/option>/g)].map((m) => text(m[1]));

    // ---- A: the picker ----
    let p = await see(R + 'sales', days);
    check('A1 All tills is where a report starts', !p.error && said(p) === 'All tills', p.error || said(p));
    check('A2 it offers every till, the removed one that traded last, and not the one that never did',
      JSON.stringify(offered(p)) === JSON.stringify(['All tills', 'Back till', 'Counter', 'Old till (removed)', 'Quay till']), JSON.stringify(offered(p)));
    check('A3 under All branches they are listed branch by branch', /<optgroup label="Main">.*<optgroup label="Quay">/.test(p.html));
    p = await see(R + 'sales', days, { ...ctx, branch: main });
    check('A4 with a branch picked, its own tills', JSON.stringify(offered(p)) === JSON.stringify(['All tills', 'Back till', 'Counter', 'Old till (removed)']), JSON.stringify(offered(p)));
    p = await see(R + 'sales', days, { ...ctx, branch: quay });
    check('A5 a branch with one till has nothing to pick', !p.error && said(p) === null, p.error || said(p));
    p = await see(R + 'sales', { ...days, till: T.quay });
    check('A6 the printed page and the file say which till, and where', said(p) === 'Quay till at Quay', said(p));
    check('A7 the filters keep the till', p.html.includes(`<input type="hidden" name="till" value="${T.quay}"/>`));

    // ---- B: every report, each till alone, and the tills together ----
    const RS = { counter: 'Rs 1.00', back: 'Rs 20.00', old: 'Rs 300.00', quay: 'Rs 4,000.00' };
    const ALL = 'Rs 4,321.00';
    const figure = [
      ['sales', R + 'sales', (q) => stat(q, 'Total collected')],
      ['items', R + 'items', (q) => stat(q, 'Sales')],
      ['orders', R + 'orders', (q) => stat(q, 'Total')],
      ['tax', R + 'tax', (q) => stat(q, 'Sales including VAT')],
      ['journal', R + 'journal', (q) => stat(q, 'Total received incl. tax')],
      ['receipts', '/backoffice/receipts', (q) => q.says.match(/without tax · (Rs [\d,.]+)/)?.[1]],
      ['patterns', I + 'sales', (q) => stat(q, 'Net sales')],
      ['staff', I + 'staff', (q) => stat(q, 'Net sales') ?? q.says.match(/Rs [\d,.]+/)?.[0]],
    ];
    for (const [name, href, of] of figure) {
      const all = await see(href, days);
      check(`B1 ${name}: All tills`, !all.error && of(all) === ALL, all.error || of(all) + ' ' + stats(all.html).join(' | '));
      const wrong = [];
      for (const t of Object.keys(T)) {
        const q = await see(href, { ...days, till: T[t] });
        if (q.error || of(q) !== RS[t]) wrong.push(`${t}: ${q.error || of(q)}`);
      }
      check(`B2 ${name}: each till alone`, wrong.length === 0, wrong.join(' | '));
      const q = await see(href, { ...days, till: T.quay }, { ...ctx, branch: main });
      check(`B3 ${name}: a till of a branch that is not the one picked is All tills of it`, !q.error && of(q) === 'Rs 321.00' && said(q) === 'All tills', q.error || of(q));
      const x = await see(href, { ...days, till: theirs });
      check(`B4 ${name}: another account's till is All tills`, !x.error && of(x) === ALL && said(x) === 'All tills', x.error || of(x));
    }
    p = await see(I + 'menu', { till: T.back });
    check('B5 product performance: the Mug alone sold at the Back till', !p.error && said(p) === 'Back till at Main' && rowsOf(p.html).some((r) => /Mug/.test(r) && /Rs 20\.00/.test(r)) && !rowsOf(p.html).some((r) => /Sofa/.test(r) && /Rs 4,000/.test(r)), p.error || rowsOf(p.html).join(' / '));
    check('B6 the days and the way on keep the till', p.html.includes(`?days=7&amp;till=${T.back}`) && p.html.includes(`&amp;till=${T.back}" class="card-link"`), p.html.match(/href="[^"]*reports\/items[^"]*"/)?.[0]);

    // ---- C: the tills side by side ----
    p = await see(R + 'sales', days);
    const byTill = p.html.match(/<h2>By till<\/h2>.*?<\/table>/)?.[0] ?? '';
    check('C1 the Sales summary sets the tills side by side, the best first',
      JSON.stringify(rowsOf(byTill).slice(1).map((r) => r.split(' | ').slice(0, 5).join('|'))) === JSON.stringify(['Quay till|Quay|1||Rs 4,000.00', 'Old till (removed)|Main|1||Rs 300.00', 'Back till|Main|1||Rs 20.00', 'Counter|Main|1||Rs 1.00']), rowsOf(byTill).join(' / '));
    check('C2 each opens the same report for that till', byTill.includes(`href="/backoffice/reports/sales?from=${days.from}&amp;to=${days.to}&amp;till=${T.quay}"`));
    p = await see(R + 'sales', { ...days, till: T.back });
    check('C3 one till is not set beside itself', !p.error && !p.html.includes('<h2>By till</h2>'), p.error);
    p = await see(R + 'orders', days);
    check('C4 a receipt says its till under All tills', !p.error && p.says.includes('Quay till') && p.says.includes('Back till'), p.error);

    // ---- D: day closing and time cards ----
    p = await see(R + 'day-close', { ...days, till: T.back });
    const heads = (q) => [...q.html.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => text(m[1]));
    check('D1 day closing: the Back till\'s closed day and no other', !p.error && heads(p).length === 1 && heads(p)[0].includes('Back till'), p.error || heads(p).join(' / '));
    p = await see(R + 'day-close', { ...days, till: T.counter });
    check('D2 the Counter\'s open day and no other', !p.error && heads(p).length === 1 && /Day open now.*Counter/.test(heads(p)[0]), p.error || heads(p).join(' / '));
    p = await see(R + 'day-close', days);
    check('D3 All tills: the four', !p.error && heads(p).length === 4, p.error || heads(p).join(' / '));
    p = await see(R + 'timecards', { ...days, till: T.counter });
    check('D4 time cards: a spell is the till\'s where it began, with its end at another', !p.error && stat(p, 'Hours worked') === '1 h 59', p.error || stats(p.html).join(' | '));
    p = await see(R + 'timecards', { ...days, till: T.back });
    check('D5 and not the till\'s where it ended', !p.error && p.says.includes('Nobody clocked in'), p.error);

    // ---- E: money that is not a sale: deposits, and accounts paid at another till than the sale's ----
    const ravi = (await one(`insert into customers (tenant_id, name) values ($1,'Ravi') returning id`, [tid])).id;
    const bill = await sale('back', acct, ravi);
    await push([op('account.pay', { id: id(), number: 'RT-A000001', customer_id: ravi, store_id: main, device_id: T.counter, device_time: at(10), payment: { payment_type_id: cash, amount: 700 }, lines: [{ bill_id: bill.rc, amount: 700 }] })]);
    await push([op('deposit.create', { id: id(), store_id: main, device_id: T.counter, number: 'RT-D000001', customer_id: ravi, collect_by: '2099-12-31', device_time: at(9),
      lines: [{ id: id(), item_id: goods.old, name: 'Lamp', qty: 1000, unit_price: 30000 }], payment: { id: id(), payment_type_id: cash, amount: 5000 } })]);
    p = await see(R + 'sales', { ...days, till: T.counter });
    check('E1 the till that took a deposit and an account payment says so', !p.error && p.says.includes('Deposits: Rs 50.00 taken') && p.says.includes('Rs 7.00 was paid on accounts'), p.error || p.says.match(/Deposits:.{0,80}|Customer accounts:.{0,300}/g)?.join(' / '));
    p = await see(R + 'sales', { ...days, till: T.back });
    check('E2 and another till does not', !p.error && !p.says.includes('Deposits:') && p.says.includes('Customer accounts: Rs 20.00') && p.says.includes('Rs 0.00 was paid on accounts'), p.error || p.says.match(/Customer accounts:.{0,300}/)?.[0]);
    const got = async (t) => stat(await see(R + 'journal', { ...days, ...(t ? { till: T[t] } : {}) }), 'Total received incl. tax');
    check('E3 the journal: money goes with the sale it paid, so the tills still add up', (await got('back')) === 'Rs 27.00' && (await got('counter')) === 'Rs 1.00' && (await got()) === 'Rs 4,328.00', [await got('back'), await got('counter'), await got()].join(' / '));
    p = await see(R + 'journal', { ...days, till: T.counter });
    check('E4 its deposits are the till\'s that took them', !p.error && p.says.includes('Rs 50.00 taken'), p.error);
    p = await see(R + 'journal', { ...days, till: T.back });
    check('E5 and are not on another\'s', !p.error && !p.says.includes('Deposits / part payments'), p.error);

    // ---- F: the journal's own address, and its file ----
    p = await see(R + 'journal', { ...days, till: T.back });
    check('F1 the file is of the same till as the page', p.html.includes(`/backoffice/reports/journal/pdf?from=${days.from}&amp;to=${days.to}&amp;till=${T.back}`), p.html.match(/journal\/pdf[^"]*/)?.[0]);
    const pdf = async (q, who = ctx) => {
      const res = await code(c, who, 'app/backoffice/reports/journal/pdf/route.ts').GET(new Request('http://localhost/?' + new URLSearchParams({ ...days, ...q })));
      const { PDFDocument } = require(path.join(__dirname, '..', '..', 'web', 'node_modules', 'pdf-lib'));
      return res.status === 200 ? (await PDFDocument.load(await res.arrayBuffer())).getTitle() : 'answered ' + res.status;
    };
    let t = await pdf({ till: T.back });
    check('F2 the file says which till, and where', t.includes('Two Shops, Main, Back till ·'), t);
    t = await pdf({});
    check('F3 of the whole business it says neither', t.includes('· Two Shops ·'), t);
    t = await pdf({}, { ...ctx, branch: quay });
    check('F4 of a branch, its name', t.includes('Two Shops, Quay ·'), t);

    // ---- H: the dashboard ----
    const H = '/backoffice';
    const today = { from: days.to, to: days.to };
    const gross = (q) => q.says.match(/Total gross sales (Rs [\d,.]+)/)?.[1];
    const now = (q) => q.says.match(/Sales today(?: on [^R]*)? (Rs [\d,.]+)/)?.[1];
    // E sold a second Mug at the Back till, on account
    const D = { counter: 'Rs 1', back: 'Rs 40', old: 'Rs 300', quay: 'Rs 4,000' };
    const near = (a, b) => (a ?? '').replace(/\.00$/, '') === b;
    p = await see(H, today);
    check('H1 the dashboard starts at All tills', !p.error && said(p) === 'All tills' && near(gross(p), 'Rs 4,341') && near(now(p), 'Rs 4,341') && p.says.includes('By branch'), p.error || [said(p), gross(p), now(p)].join(' / '));
    const off = [];
    for (const t of Object.keys(T)) {
      const q = await see(H, { ...today, till: T[t] });
      const recent = [...new Set([...q.html.matchAll(/RT-(\w+)-\d+/g)].map((m) => m[1]))].join();
      if (q.error || !near(gross(q), D[t]) || !near(now(q), D[t]) || recent !== t) off.push(`${t}: ${q.error || [gross(q), now(q), recent].join(' / ')}`);
    }
    check('H2 each till alone: today, the days picked and the latest receipts', off.length === 0, off.join(' | '));
    p = await see(H, { ...today, compare: '1', till: T.back });
    check('H3 it says which till, and that its day is closed', p.says.includes('Sales today on Back till') && p.says.includes('For the days picked on Back till') && p.says.includes('Not open on this till'), p.says.slice(0, 900));
    check('H4 no branch is set beside the others for one till', !p.says.includes('By branch'));
    const kept = [...p.html.matchAll(/href="([^"]*(?:reports\/(?:sales|items|tax|day-close)|backoffice\?from|backoffice\/receipts\?t)[^"]*)"/g)].map((m) => m[1]);
    check('H5 every way on from its figures keeps the till', kept.length >= 8 && kept.every((h) => h.includes('till=' + T.back)), kept.filter((h) => !h.includes('till=')).join(' '));
    p = await see(H, { ...today, till: T.counter });
    check('H6 the Counter\'s day is open', p.says.includes('Day on Counter') && !p.says.includes('Not open on this till') && !/open on \d tills/.test(p.says));
    p = await see(H, { ...today, till: T.quay }, { ...ctx, branch: main });
    check('H7 a till of a branch that is not the one picked is All tills of it', !p.error && said(p) === 'All tills' && near(gross(p), 'Rs 341'), p.error || gross(p));
    p = await see(H, { ...today, till: theirs });
    check('H8 and another account\'s is All tills', !p.error && said(p) === 'All tills' && near(gross(p), 'Rs 4,341'), p.error || gross(p));
    p = await see(H, { ...today, till: T.back }, { ...ctx, scope: [quay] });
    check('H9 a branch\'s manager is told nothing of another\'s till', !p.error && near(gross(p), 'Rs 4,000') && !/Back till|Counter|Old till/.test(p.says), p.error || gross(p));

    // ---- G: a login that works at one branch ----
    const mgr = { ...ctx, scope: [quay] };
    p = await see(R + 'sales', { ...days, till: T.back }, mgr);
    check('G1 a branch\'s manager is not offered, or told of, another branch\'s till', !p.error && stat(p, 'Total collected') === 'Rs 4,000.00' && !/Back till|Counter|Old till/.test(p.says), p.error || p.says.slice(0, 300));
    p = await see(R + 'sales', days, { ...ctx, scope: [main] });
    check('G2 one with several tills picks between them', JSON.stringify(offered(p)) === JSON.stringify(['All tills', 'Back till', 'Counter', 'Old till (removed)']) && stat(p, 'Total collected') === 'Rs 341.00', p.error || JSON.stringify(offered(p)) + stat(p, 'Total collected'));
  } catch (e) {
    failures++;
    console.log('FAIL it broke: ' + ((e && e.stack) || e));
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
  console.log(failures ? `${failures} failed` : 'report-tills: all passed');
  process.exit(failures ? 1 : 0);
})();
