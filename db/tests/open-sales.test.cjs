// open-sales.test.cjs — the sales a till left open, seen in the back office.
// The bell said "1 sale left open since an earlier day" and its link opened a
// page of paid receipts, where an unpaid sale never shows. That page now lists
// what is not paid, whatever days are picked, and one that no till holds any
// more can be taken off the list. Taking it off changes nothing about the sale
// itself: a till that still holds it can be paid, and the server takes it.
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/open-sales.test.cjs
const crypto = require('crypto');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { open, code, text } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}
const op = (type, payload) => ({ op_id: crypto.randomUUID(), type, payload });
const id = () => crypto.randomUUID();
const PAGE = '/backoffice/reports/orders';

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  try {
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-os@example.com')`, [admin]);
    const made = (await one(`select platform.create_tenant_of_type($1,'Open Laundry','Main','OS1','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const tid = made.tenant_id, store = made.store_id, owner = made.employee_id;
    const dev = (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,'Counter','T1') returning id`, [tid, store])).id;
    const shirt = await one(`insert into items (tenant_id, name, price) values ($1,'Shirt ironing',7500) returning id`, [tid]);
    const cash = (await one(`select id from payment_types where tenant_id = $1 and kind = 'cash' limit 1`, [tid])).id;
    const push = async (ops) => {
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      try { return (await c.query('select sync_push($1, $2::jsonb) as r', [owner, JSON.stringify(ops)])).rows[0].r; }
      finally { await c.query('RESET ROLE'); }
    };
    const said = (out) => out.map((o) => o.status + (o.code ? ':' + o.code : '')).join(' ');

    const old = id(), line = id();
    const made1 = await push([
      op('shift.open', { id: id(), device_id: dev, opening_float: 0, opened_at: new Date().toISOString() }),
      op('ticket.create', { id: old, store_id: store }),
      op('ticket.add_line', { id: line, ticket_id: old, item_id: shirt.id, qty: 2000 }),
    ]);
    check('S0 the till leaves a sale open', made1.every((o) => o.status === 'applied'), said(made1));
    // 42 days ago, as the one in the field
    await c.query(`update tickets set created_at = now() - interval '42 days' where id = $1`, [old]);
    await c.query(`update ticket_lines set created_at = now() - interval '42 days' where ticket_id = $1`, [old]);

    const ctx = { tenantId: tid, employeeId: owner, mode: 'retail', premium: true, scope: null };
    const see = async (href, sp) => {
      await c.query('SAVEPOINT pg');
      try {
        const html = await open(c, ctx, href, sp);
        await c.query('RELEASE SAVEPOINT pg');
        return { html, says: text(html) };
      } catch (e) {
        await c.query('ROLLBACK TO SAVEPOINT pg');
        return { html: '', says: '', error: (e && e.stack) || String(e) };
      }
    };
    const alerts = async () => (await (await code(c, ctx, 'app/backoffice/alerts/route.ts').GET()).json()).alerts;
    const stale = async () => (await alerts()).find((a) => a.id.startsWith('stale-'));
    const send = async (who, fn, fields) => {
      const f = new FormData();
      for (const [k, v] of Object.entries(fields)) f.set(k, v);
      await c.query('SAVEPOINT act');
      try {
        await code(c, who, 'app/backoffice/reports/orders/actions.ts')[fn](f);
        await c.query('RELEASE SAVEPOINT act');
        return 'no redirect';
      } catch (e) {
        const m = (e && e.message) || String(e);
        if (m.startsWith('redirect ')) { await c.query(m.includes('err=') ? 'ROLLBACK TO SAVEPOINT act' : 'RELEASE SAVEPOINT act'); return decodeURIComponent(m.slice(9)); }
        await c.query('ROLLBACK TO SAVEPOINT act');
        return 'error ' + m;
      }
    };

    // the bell and its link
    const a1 = await stale();
    check('A1 the bell says it, and leads to where it can be seen', !!a1 && a1.href === PAGE + '#open', JSON.stringify(a1));

    // the page, on today's dates: the sale is from six weeks ago and unpaid
    const p1 = await see(PAGE, {});
    check('P1 the page opens', !p1.error, p1.error);
    check('P1 it lists what is not paid, whatever the days picked', /Not paid yet/.test(p1.says) && /Shirt ironing/.test(p1.says) && /150\.00/.test(p1.says), p1.says.slice(0, 400));
    check('P1 in a shop\'s words', !/\border(s)?\b|\btable\b|kitchen/i.test(p1.says.split('Not paid yet')[1] ?? 'order'), (p1.says.split('Not paid yet')[1] ?? '').slice(0, 300));

    // the bell counts every branch, so what it leads to does too, whichever branch is picked
    const here = (await one(`insert into stores (tenant_id, name, code) values ($1,'Second','OS9') returning id`, [tid])).id;
    ctx.branch = here;
    const pb = await see(PAGE, {});
    check('B1 with another branch picked, it is still listed, under its own branch', !pb.error && /Shirt ironing/.test(pb.says) && /Branch/.test(pb.says.split('Not paid yet')[1] ?? ''), pb.error ?? pb.says.slice(0, 400));
    check('B1 and says what to do when no till has it', /If no till has it any more, take it off this list/.test(pb.says));
    delete ctx.branch;
    await c.query(`update stores set deleted_at = now() where id = $1`, [here]);

    // the dashboard's row leads there too
    const d1 = await see('/backoffice', {});
    check('D1 the dashboard opens', !d1.error, d1.error);
    check('D1 its row of open sales leads there, in a shop\'s words', d1.html.includes(`href="${PAGE}#open"`) && /Open sales/.test(d1.says) && !/Open orders/i.test(d1.says));

    // taken off the list: not offered to someone who may not set up tills (the action
    // asks the same permission, which this harness stands in for)
    const role = (await one(`insert into roles (tenant_id, name, permissions) values ($1,'Looker','["reports.view"]'::jsonb) returning id`, [tid])).id;
    const looker = (await one(`insert into employees (tenant_id, name, role_id) values ($1,'Looker',$2) returning id`, [tid, role])).id;
    const p2 = await see(PAGE, {});
    check('H0 the owner is offered to take it off', /Take off this list/.test(p2.says));
    const lookerSees = await open(c, { ...ctx, employeeId: looker }, PAGE, {});
    check('H0 someone who only reads reports sees it and is not offered that', /Shirt ironing/.test(text(lookerSees)) && !/Take off this list/.test(text(lookerSees)));

    const h1 = await send(ctx, 'hideOpenSale', { id: old });
    check('H1 it is taken off', h1.includes('ok='), h1);
    const row = await one(`select status, hidden_at is not null as hidden, hidden_by from tickets where id = $1`, [old]);
    check('H1 the sale itself is as it was', row.status === 'open' && row.hidden && row.hidden_by === owner, JSON.stringify(row));
    check('H1 the bell stops saying it', !(await stale()));
    const p3 = await see(PAGE, {});
    check('H1 the page lists it apart, with a way back', /Taken off the list \(1\)/.test(p3.says) && /Put it back/.test(p3.says) && !/Not paid yet/.test(p3.says), p3.says.slice(0, 400));

    const back = await send(ctx, 'showOpenSale', { id: old });
    check('H2 put back, it is listed again', back.includes('ok=') && !!(await stale()), back);

    // taken off, and then the till that held it after all adds to it: it is news again
    await send(ctx, 'hideOpenSale', { id: old });
    // (inside one transaction now() does not move: the hiding is put a day back)
    await c.query(`update tickets set hidden_at = now() - interval '1 day' where id = $1`, [old]);
    const more = id();
    await push([op('ticket.add_line', { id: more, ticket_id: old, item_id: shirt.id, qty: 1000 })]);
    check('H3 something added since brings it back', !!(await stale()) && /Not paid yet/.test((await see(PAGE, {})).says));

    // and taken off, then paid on that till: the server takes the money
    await send(ctx, 'hideOpenSale', { id: old });
    const paid = await push([op('receipt.create', { id: id(), ticket_id: old, store_id: store, device_id: dev, number: 'OS1-1', device_seq: 1,
      device_time: new Date().toISOString(), payments: [{ payment_type_id: cash, amount: 22500 }] })]);
    const after = await one(`select status from tickets where id = $1`, [old]);
    check('H4 a hidden sale can still be paid at its till', said(paid) === 'applied' && after.status === 'paid', said(paid) + ' ' + after.status);
    check('H4 and is gone from the lists', !/Shirt ironing.*Put it back/.test((await see(PAGE, {})).says.split('Receipts shown')[0]) && !(await stale()));

    // another business cannot touch it
    const other = (await one(`select platform.create_tenant_of_type($1,'Other Shop','Main','OS2','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const h5 = await send({ ...ctx, tenantId: other.tenant_id, employeeId: other.employee_id }, 'hideOpenSale', { id: old });
    check('H5 another business is refused', h5.includes('err='), h5);
  } catch (e) {
    failures++;
    console.log('FAIL the suite stopped: ' + (e.stack || e));
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.end();
  }
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
