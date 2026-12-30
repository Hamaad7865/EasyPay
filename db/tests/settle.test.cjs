// settle.test.cjs — a customer's account settled in the back office, the
// receipt of a bill over the account page, and who owes what with its PDF
// (2026-12-30; web/lib/settle.ts, web/lib/owed.ts, backoffice/accounts).
//   - a part payment goes on the oldest bills first; an invoice is paid
//     through its own payment; the pages, the journal's rows and the tills'
//     pull all see it; no till's drawer does
//   - more than is owed, a figure that changed, another customer's bill, an
//     On account payment type, a role without the right or another branch's
//     bill are refused, and the same form sent twice is recorded once
// Runs in ONE transaction that is rolled back: it leaves nothing behind.
// Usage: node db/tests/settle.test.cjs
const crypto = require('crypto');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');
const { open, code, text, rowsOf, stats } = require('./page.cjs');

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond || extra === undefined ? '' : ' ' + extra));
  if (!cond) failures++;
}
const id = () => crypto.randomUUID();
const op = (type, payload) => ({ op_id: id(), type, payload });

(async () => {
  const c = new Client({ connectionString: devguard.envMap().DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  await c.query('BEGIN');
  const one = async (sql, params) => (await c.query(sql, params)).rows[0];
  try {
    const admin = id();
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, 'admin-settle@example.com')`, [admin]);
    const made = (await one(`select platform.create_tenant_of_type($1,'Settle Shop','Main','ST1','Owner',$2,'premium','retail') as r`, [admin, id()])).r;
    const tid = made.tenant_id, store = made.store_id, owner = made.employee_id;
    const store2 = (await one(`insert into stores (tenant_id, name, code) values ($1,'North','ST2') returning id`, [tid])).id;
    const dev = (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,'T1','T1') returning id`, [tid, store])).id;
    const dev2 = (await one(`insert into pos_devices (tenant_id, store_id, name, code) values ($1,$2,'T2','T1') returning id`, [tid, store2])).id;
    const cash = (await one(`select id from payment_types where tenant_id = $1 and kind = 'cash' and deleted_at is null limit 1`, [tid])).id;
    const bank = (await one(`select id from payment_types where tenant_id = $1 and name = 'Bank transfer' and deleted_at is null`, [tid])).id;
    const acct = (await one(`select id from payment_types where tenant_id = $1 and kind = 'account' and deleted_at is null`, [tid])).id;
    const cust = async (n, p) => (await one(`insert into customers (tenant_id, name, phone) values ($1,$2,$3) returning id`, [tid, n, p])).id;
    const priya = await cust('Priya', '52501111'), ravi = await cust('Ravi', '52502222');
    const hat = (await one(`insert into items (tenant_id, name, price) values ($1,'Hat',10000) returning id`, [tid])).id;
    let seq = 0;
    const sale = async (who, qty, daysAgo, at = store, d = dev) => {
      const tk = id(), rc = id(), number = `${at === store ? 'ST1' : 'ST2'}-T1-${String(++seq).padStart(6, '0')}`;
      const ops = [op('ticket.create', { id: tk, store_id: at }), op('ticket.update_meta', { ticket_id: tk, customer_id: who }),
        op('ticket.add_line', { id: id(), ticket_id: tk, item_id: hat, name_snapshot: 'Hat', unit_price: 10000, qty: qty * 1000 }),
        op('receipt.create', { id: rc, ticket_id: tk, store_id: at, device_id: d, number, device_seq: seq, device_time: new Date(Date.now() - 60000).toISOString(), payments: [{ payment_type_id: acct, amount: qty * 10000 }] })];
      await c.query('SET LOCAL ROLE app_user');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
      const out = (await c.query('select sync_push($1, $2::jsonb) as r', [owner, JSON.stringify(ops)])).rows[0].r;
      await c.query('RESET ROLE');
      if (out.some((o) => o.status !== 'applied')) throw new Error('refused ' + JSON.stringify(out));
      if (daysAgo) await c.query(`update account_bills set day = day - $2::int where id = $1`, [rc, daysAgo]);
      return { id: rc, number };
    };
    const b1 = await sale(priya, 1, 40), b2 = await sale(priya, 2, 5), rb = await sale(ravi, 3, 0), nb = await sale(priya, 1, 2, store2, dev2);
    const inv = id();
    await c.query(`insert into invoices (id, tenant_id, store_id, status, number, seq, issued_on, terms, customer_id, buyer_name, total, paid)
                   values ($1,$2,$3,'issued','INV-000001',1,current_date - 10,'receipt',$4,'Priya',50000,0)`, [inv, tid, store, priya]);
    const owed = async (b) => Number((await one(`select account_owed(b) as o from account_bills b where id = $1`, [b.id])).o);

    const ctx = { tenantId: tid, employeeId: owner, mode: 'retail' };
    const file = 'backoffice/accounts/[customer]';
    const see = async (who, href, sp = {}, opts) => {
      await c.query('SAVEPOINT pg');
      try { const html = await open(c, who, href, sp, opts); await c.query('RELEASE SAVEPOINT pg'); return { html, says: text(html) }; }
      catch (e) { await c.query('ROLLBACK TO SAVEPOINT pg'); return { html: '', says: '', error: (e && e.stack) || String(e) }; }
    };
    const acc = (cu, sp = {}, who = ctx) => see(who, '/backoffice/accounts/' + cu, sp, { params: { customer: cu }, file });
    // the form as the panel sends it; what comes back is the address the action goes to
    const send = async (fields, docs, who = ctx) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ customer: priya, from: 'customer', payment: id(), type: bank, reference: '', ...fields })) f.set(k, v);
      for (const d of docs) f.append('doc', d);
      await c.query('SAVEPOINT act');
      try { await code(c, who, 'app/backoffice/accounts/actions.ts').settle(f); return 'no redirect'; }
      catch (e) {
        const m = (e && e.message) || String(e);
        await c.query(m.startsWith('redirect ') && m.includes('ok=') ? 'RELEASE SAVEPOINT act' : 'ROLLBACK TO SAVEPOINT act');
        return decodeURIComponent(m);
      }
    };
    const t = (kind, d, cents) => `${kind}:${d}:${cents}`;

    // ---- the receipt over the account page ----
    let p = await acc(priya);
    check('R1 the account opens, a bill links to its receipt over this page and to no other page', !p.error && p.html.includes(`href="/backoffice/accounts/${priya}?receipt=${b1.id}"`) && !p.html.includes('/backoffice/receipts?q='), p.error);
    check('R1 and no receipt is open yet', !p.html.includes('class="rc-pop"'));
    p = await acc(priya, { receipt: b1.id });
    check('R2 a bill pressed on opens its receipt there', !p.error && p.html.includes('class="rc-pop"') && p.says.includes('Receipt ' + b1.number), p.error);
    const peek = await code(c, ctx, 'app/backoffice/reports/journal/peek/route.ts').GET(new Request(`http://localhost/x?kind=receipt&id=${b1.id}`));
    check('R3 hovering it is answered with the same paper', peek.status === 200 && (await peek.json()).title === b1.number);

    // ---- who owes what ----
    p = await see(ctx, '/backoffice/accounts');
    check('W1 the invoice counts beside the bills', !p.error && stats(p.html).join(' | ') === 'Total owed: Rs 1,200.00 | Customers owing: 2 | Overdue: Rs 600.00', p.error || stats(p.html).join(' | '));
    check('W1 and the PDF is offered', p.html.includes('href="/backoffice/accounts/pdf"') && p.says.includes('Print who owes what'));
    const row = rowsOf(p.html).find((r) => r.startsWith('Priya'));
    check('W2 Priya: four open, one an invoice, Rs 900.00', !!row && row.includes('| 4 1 invoice |') && row.includes('| Rs 900.00 |'), row);
    const pdf = async (qs = '') => { const r = await code(c, ctx, 'app/backoffice/accounts/pdf/route.ts').GET(new Request('http://localhost/x' + qs)); return { status: r.status, type: r.headers.get('content-type'), bytes: Buffer.from(await r.arrayBuffer()) }; };
    const f1 = await pdf(), f2 = await pdf('?q=ravi');
    check('W3 the file is a PDF, and a search makes a shorter one', f1.status === 200 && f1.type === 'application/pdf' && f1.bytes.subarray(0, 5).toString() === '%PDF-' && f2.bytes.length < f1.bytes.length, `${f1.status} ${f1.bytes.length} ${f2.bytes.length}`);
    if (process.env.PDF_OUT) require('fs').writeFileSync(process.env.PDF_OUT, f1.bytes);

    // ---- settling ----
    p = await see(ctx, '/backoffice/customers/' + priya, {}, { params: { customer: priya }, file: 'backoffice/customers/[customer]' });
    check('S1 her page has Settle account', !p.error && p.says.includes('Settle account'), p.error);
    let went = await send({ amount: '150' }, [t('bill', b2.id, 20000), t('bill', b1.id, 10000)]);
    check('S2 Rs 150.00 on two bills comes back to her page and says what is left', went.startsWith(`redirect /backoffice/customers/${priya}?ok=Rs 150.00 received, payment ST1-BO-A000001.`) && went.includes('Rs 150.00 is still owed'), went);
    check('S2 the oldest is paid off, the rest is on the next', (await owed(b1)) === 0 && (await owed(b2)) === 15000);
    const pay = await one(`select q.*, (select count(*)::int from cash_movements m where m.account_payment_id = q.id) as drawer from account_payments q where tenant_id = $1`, [tid]);
    check('S2 it is of no till and no shift, by the one who typed it, and in no drawer', pay.device_id === null && pay.shift_id === null && pay.employee_id === owner && pay.store_id === store && Number(pay.amount) === 15000 && pay.drawer === 0, JSON.stringify(pay));
    await c.query('SET LOCAL ROLE app_user'); await c.query(`select set_config('app.tenant_id', $1, true)`, [tid]);
    const pulled = (await c.query(`select sync_pull($1, 0, 5000) as r`, [store])).rows[0].r; await c.query('RESET ROLE');
    const mine = (pulled.changes?.account_bills ?? []).find((b) => b.id === b2.id);
    check('S3 the tills are told: the bill comes down with what was paid', !!mine && Number(mine.paid) === 5000, JSON.stringify(mine));
    p = await acc(priya);
    check('S3 her account shows it, and its lines still agree with its bills', p.says.includes('Paid, Bank transfer · ST1-BO-A000001') && !p.says.includes("The account's lines come to"), p.error);
    const jd = await (async () => { await c.query('SET LOCAL ROLE app_user'); try { return await code(c, ctx, 'lib/journal-db.ts').journalData(c, tid, '2020-01-01', '2100-01-01', true); } finally { await c.query('RESET ROLE'); } })();
    check('S3 the Sales journal has the money', JSON.stringify(jd).includes('Bank transfer'));

    went = await send({ amount: '600', type: cash, reference: 'by hand' }, [t('bill', b2.id, 15000), t('invoice', inv, 50000)]);
    check('S4 an invoice and a bill together, Rs 600.00 of Rs 650.00', went.includes('ok=Rs 600.00 received, payment ST1-BO-A000002') && went.includes('Rs 50.00 is still owed'), went);
    const ip = await one(`select i.paid, p.method, p.reference, p.amount from invoices i join invoice_payments p on p.invoice_id = i.id where i.id = $1`, [inv]);
    check('S4 the older invoice is paid whole by its own payment, in cash; the bill has the rest', Number(ip.paid) === 50000 && ip.method === 'cash' && ip.reference === 'by hand' && (await owed(b2)) === 5000, JSON.stringify(ip));

    // ---- what is refused ----
    const count = async () => Number((await one(`select count(*) as n from account_payments where tenant_id = $1`, [tid])).n);
    const before = await count();
    went = await send({ amount: '60' }, [t('bill', b2.id, 5000)]);
    check('N1 more than is owed is refused', went.includes('err=That is more than'), went);
    went = await send({ amount: '50' }, [t('bill', b2.id, 15000)]);
    check('N2 a figure that changed since the form was opened is refused', went.includes('err=What this customer owes has changed'), went);
    went = await send({ amount: '50' }, [t('bill', rb.id, 30000)]);
    check("N3 another customer's bill is refused", went.includes('err=What this customer owes has changed'), went);
    went = await send({ amount: '50', type: acct }, [t('bill', b2.id, 5000)]);
    check('N4 On account pays nothing', went.includes('err=Say how it was paid'), went);
    went = await send({ amount: '50' }, []);
    check('N5 nothing ticked is refused', went.includes('err=Tick at least one bill'), went);
    const role = (await one(`insert into roles (tenant_id, name, permissions) values ($1,'Looks','["backoffice.access","reports.view"]'::jsonb) returning id`, [tid])).id;
    const cara = (await one(`insert into employees (tenant_id, name, role_id) values ($1,'Cara',$2) returning id`, [tid, role])).id;
    went = await send({ amount: '50' }, [t('bill', b2.id, 5000)], { ...ctx, employeeId: cara });
    check('N6 a role that may not take payment is refused, and is not offered it', went.includes('err=Your role cannot take payments') && !(await acc(priya, {}, { ...ctx, employeeId: cara })).says.includes('Settle account'), went);
    const north = { ...ctx, scope: [store] };
    p = await acc(priya, {}, north);
    check("N7 a login of one branch sees the other's bill named, with nothing to press", p.says.includes(nb.number) && !p.html.includes('receipt=' + nb.id) && !(await acc(priya, { receipt: nb.id }, north)).html.includes('class="rc-pop"'), p.error);
    went = await send({ amount: '100' }, [t('bill', nb.id, 10000)], north);
    check('N7 and cannot settle it', went.includes('err=') && (await owed(nb)) === 10000, went);
    check('N8 none of it was recorded', (await count()) === before);

    const same = { amount: '50', payment: id(), from: 'account' };
    went = await send(same, [t('bill', b2.id, 5000)]);
    const again = await send(same, [t('bill', b2.id, 5000)]);
    check('D1 the same form sent twice is one payment', went.startsWith(`redirect /backoffice/accounts/${priya}?ok=Rs 50.00 received`) && again.includes('ok=This payment was already recorded') && (await count()) === before + 1 && (await owed(b2)) === 0, went + ' / ' + again);
    went = await send({ amount: '100' }, [t('bill', nb.id, 10000)], { ...ctx, branch: store });
    check('D2 paid at the branch the back office is on, whichever branch sold', went.includes('payment ST1-BO-A000004') && (await owed(nb)) === 0, went);
    p = await acc(priya);
    check('D3 all paid: nothing owed, and no Settle account', !p.error && p.says.includes('Nothing is owed on account') && !p.says.includes('Settle account'), p.error);
  } catch (e) {
    console.log('FAIL the suite stopped: ' + ((e && e.stack) || e));
    failures++;
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    await c.end();
  }
  console.log(failures ? `${failures} FAILED` : 'ALL PASS');
  process.exit(failures ? 1 : 0);
})();
