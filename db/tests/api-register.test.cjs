// api-register.test.cjs — which login may set a till up (the API's
// /devices/register and /devices/key).
// The server takes a till's word for who rang something up, and who approved
// it, only from a login that may set up tills (settings.device: the owner's,
// a manager's). A till set up under a cashier's or a waiter's login has every
// approval ignored: a refund a manager approved with their PIN is refused
// after the money has moved. So such a login is told, at set-up, to use the
// owner's or a manager's; and it is not given a till's key in its own name.
//
// The API is run here, in this process, from hello.ts as it is: nothing is
// deployed and nothing is asked of the hosted sign-in service. A token is
// checked the way the API checks one, against a key this test makes and
// serves itself. The restaurant, its logins and its tills are set up straight
// in the dev database and taken away again.
// Usage: node db/tests/api-register.test.cjs
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { Client } = require('pg');
const devguard = require('./require-dev.cjs');

const ROOT = path.join(__dirname, '..', '..');
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}

(async () => {
  const env = devguard.envMap();
  const jose = require(path.join(ROOT, 'node_modules', 'jose'));
  // the sign-in service's key, stood in for: the API fetches it from here
  const made = await jose.generateKeyPair('ES256');
  const other = await jose.generateKeyPair('ES256');
  const jwk = { ...(await jose.exportJWK(made.publicKey)), kid: 'test-key', alg: 'ES256', use: 'sig' };
  const server = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  process.env.DATABASE_URL = env.DATABASE_URL;
  process.env.NEON_AUTH_BASE_URL = origin + '/auth';
  process.env.NEON_AUTH_JWKS_URL = origin + '/jwks';
  const token = (sub, key = made.privateKey) =>
    new jose.SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: 'test-key' }).setSubject(sub).setIssuer(origin).setIssuedAt().setExpirationTime('5m').sign(key);

  // hello.ts as it is, compiled here; and what it imports from beside it
  // (till-release.ts, since tablets are offered a release by themselves),
  // which is TypeScript too and is compiled the same way when it is asked for
  const ts = require(path.join(ROOT, 'web', 'node_modules', 'typescript'));
  const real = require('module').createRequire(path.join(ROOT, 'hello.ts'));
  const compiled = new Map();
  function compile(file) {
    if (compiled.has(file)) return compiled.get(file);
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const m = { exports: {} };
    compiled.set(file, m.exports);
    new Function('require', 'module', 'exports', js)((id) => load(id, path.dirname(file)), m, m.exports);
    compiled.set(file, m.exports);
    return m.exports;
  }
  function load(id, from) {
    const beside = path.join(from, id + '.ts');
    return id.startsWith('./') && fs.existsSync(beside) ? compile(beside) : real(id);
  }
  const mod = { exports: compile(path.join(ROOT, 'hello.ts')) };
  const app = mod.exports.default;

  const c = new Client({ connectionString: env.DATABASE_URL_UNPOOLED, ssl: { require: true } });
  await c.connect();
  const tid = crypto.randomUUID(), admin = crypto.randomUUID();
  const q1 = async (sql, args) => (await c.query(sql, args)).rows[0];
  await c.query(`insert into tenants (id, tenant_id, name) values ('${tid}','${tid}','ApiRegister-Probe')`);
  try {
    const store = (await q1(`insert into stores (tenant_id, name, code) values ('${tid}','Main','ARS1') returning id`)).id;
    const role = async (name, perms) => (await q1(`insert into roles (tenant_id, name, permissions) values ($1,$2,$3::jsonb) returning id`, [tid, name, JSON.stringify(perms)])).id;
    // a login: an employee linked to a sign-in (the id is made up; no account exists anywhere)
    const login = async (name, r) => {
      const sub = crypto.randomUUID();
      const id = (await q1(`insert into employees (tenant_id, name, role_id, auth_user_id) values ($1,$2,$3,$4) returning id`, [tid, name, r, sub])).id;
      return { id, sub, bearer: 'Bearer ' + (await token(sub)) };
    };
    const owner = await login('Owner', await role('Owner', ['*']));
    const manager = await login('Manager', await role('Manager', ['sale.create', 'payment.take', 'sale.refund', 'settings.device']));
    const cashier = await login('Cashier', await role('Cashier', ['sale.create', 'payment.take', 'sale.apply_discount']));

    const call = async (method, route, authorization, body) => {
      const res = await app.request(route, {
        method,
        headers: { ...(authorization ? { authorization } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const said = await res.text();
      let json = null;
      try { json = JSON.parse(said); } catch { /* not json */ }
      return { status: res.status, json, said };
    };
    const till = (code) => ({ storeId: store, deviceId: crypto.randomUUID(), name: 'Till ' + code, code });
    const rowOf = async (id) => q1(`select (select count(*)::int from pos_devices where id = $1) as tills, (select count(*)::int from device_keys where device_id = $1 and revoked_at is null) as keys`, [id]);

    // the stand-in for the sign-in service is a real check, not a way round one
    const nobody = await call('POST', '/devices/register', undefined, till('T0'));
    const stranger = await call('POST', '/devices/register', 'Bearer ' + (await token(owner.sub, other.privateKey)), till('T0'));
    check('A0 with no token, or one signed by another key, nothing is set up', nobody.status === 401 && stranger.status === 401, nobody.status + ' ' + stranger.status);

    // A1 a cashier's login
    const t1 = till('T1');
    const no = await call('POST', '/devices/register', cashier.bearer, t1);
    const left = await rowOf(t1.deviceId);
    check('A1 a login that may not set up tills is refused at set-up', no.status === 403, no.status + ' ' + no.said.slice(0, 120));
    check('A1 and told which login to use', !!no.json && /owner/i.test(no.json.error || '') && /manager/i.test(no.json.error || '') && /PIN/.test(no.json.error || ''), no.said.slice(0, 200));
    check('A1 no till and no key were made for it', left.tills === 0 && left.keys === 0, JSON.stringify(left));

    // A2 a manager's, and the owner's
    const t2 = till('T2');
    const yes = await call('POST', '/devices/register', manager.bearer, t2);
    check('A2 a manager\'s login sets a till up and is given its key', yes.status === 200 && !!yes.json && yes.json.deviceId === t2.deviceId && /^[0-9a-f]{64}$/.test(yes.json.syncKey || ''), yes.status + ' ' + yes.said.slice(0, 120));
    const t3 = till('T3');
    const own = await call('POST', '/devices/register', owner.bearer, t3);
    check('A2 so does the owner\'s', own.status === 200 && !!own.json && /^[0-9a-f]{64}$/.test(own.json.syncKey || ''), own.status + ' ' + own.said.slice(0, 120));
    const key2 = `Device ${t2.deviceId}:${yes.json && yes.json.syncKey}`;
    const pull = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, key2);
    check('A2 and the till syncs with that key', pull.status === 200, pull.status + ' ' + pull.said.slice(0, 80));

    // A2b what a till set up with a login runs on is what it says of itself (0166)
    const runsOn = async (dev) => (await q1(`select platform from pos_devices where id = $1`, [dev]))?.platform;
    const pc = { ...till('W1'), platform: 'windows' };
    const onPc = await call('POST', '/devices/register', owner.bearer, pc);
    check('A2b a Windows till is known as one, and one that says nothing is an Android one', onPc.status === 200 && (await runsOn(pc.deviceId)) === 'windows' && (await runsOn(t3.deviceId)) === 'android', String(onPc.status));

    // A3 a key for a till that is already there
    const noKey = await call('POST', '/devices/key', cashier.bearer, { deviceId: t2.deviceId });
    const still = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, key2);
    check('A3 a login that may not set up tills is not given a till\'s key in its own name', noKey.status === 403 && !!noKey.json && /owner/i.test(noKey.json.error || ''), noKey.status + ' ' + noKey.said.slice(0, 120));
    check('A3 and the key the till has still works', still.status === 200, String(still.status));
    const newKey = await call('POST', '/devices/key', owner.bearer, { deviceId: t2.deviceId });
    const withNew = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, `Device ${t2.deviceId}:${newKey.json && newKey.json.syncKey}`);
    check('A3 the owner\'s login is given one, as before, and it works', newKey.status === 200 && withNew.status === 200, newKey.status + ' ' + withNew.status);

    // A4 what such a login could do before, it still can
    const me = await call('GET', '/me', cashier.bearer);
    const ownPull = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, cashier.bearer);
    check('A4 a cashier\'s login still reads its own business and syncs a till it is signed in on', me.status === 200 && !!me.json && me.json.tenantId === tid && ownPull.status === 200, me.status + ' ' + ownPull.status);

    // T1 stock between branches, sent and read by a till through the API (till-transfers.ts),
    // with the key A3 gave it
    const keyNow = `Device ${t2.deviceId}:${newKey.json && newKey.json.syncKey}`;
    const other2 = (await q1(`insert into stores (tenant_id, name, code) values ($1,'Annex','ARS2') returning id`, [tid])).id;
    const mug = (await q1(`insert into items (tenant_id, name, price, cost, track_stock) values ($1,'Mug',1000,400,true) returning id`, [tid])).id;
    await c.query(`select stock_move($1,$2,$3,null,5000,'opening',400,null,null,$4,null)`, [tid, store, mug, owner.id]);
    const sent = { op_id: crypto.randomUUID(), type: 'transfer.send', employee_id: owner.id, payload: { id: crypto.randomUUID(), store_id: store, to_store_id: other2, lines: [{ item_id: mug, variant_id: '', qty: 2000 }] } };
    const batch = { ops: [{ op_id: crypto.randomUUID(), type: 'nothing.known', employee_id: owner.id, payload: {} }, sent] };
    const went = await call('POST', '/sync/push', keyNow, batch);
    check('T1 a till sends stock to another branch in a push', went.status === 200 && Array.isArray(went.json) && went.json.map((r) => r.status).join() === 'rejected,applied', went.status + ' ' + went.said.slice(0, 200));
    const twice = await call('POST', '/sync/push', keyNow, batch);
    const held = (await q1(`select qty from stock_levels where store_id = $1 and item_id = $2`, [store, mug])).qty;
    check('T1 pushed again it is not sent again', twice.status === 200 && twice.json?.[1]?.status === 'applied' && twice.json[1].replayed === true && held === 3000, twice.said.slice(0, 200) + ' ' + held);
    const list = await call('GET', `/transfers?storeId=${store}`, keyNow);
    check('T1 it reads its transfers', list.status === 200 && list.json?.transfers?.length === 1 && list.json.transfers[0].id === sent.payload.id && list.json.branches?.length === 2, list.status + ' ' + list.said.slice(0, 200));
    const there = await call('GET', `/stock/branches?storeId=${store}&item=${mug}`, keyNow);
    check('T1 and what the other branches hold', there.status === 200 && there.json?.branches?.length === 1 && there.json.branches[0].name === 'Annex', there.status + ' ' + there.said.slice(0, 200));
    const notIts = await call('GET', `/transfers?storeId=${other2}`, keyNow);
    check('T1 of its own store only', notIts.status === 400, String(notIts.status));

    // A5 a till that EasyPay removed (migration 0104): its tablet still holds
    // what it sold, and is not set up again as it is
    await c.query(`insert into platform.admins (auth_user_id, email) values ($1, $2)`, [admin, `test-admin-${admin}@example.com`]);
    await c.query(`select platform.remove_till($1, $2)`, [admin, t3.deviceId]);
    const gone = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, `Device ${t3.deviceId}:${own.json && own.json.syncKey}`);
    check('A5 a removed till\'s key opens nothing', gone.status === 401, String(gone.status));
    const back = await call('POST', '/devices/register', owner.bearer, t3);
    check('A5 the tablet that was it is not set up again as it is, and is told to clear the app\'s data',
      back.status === 409 && !!back.json && back.json.why === 'removed' && /Clear data/.test(back.json.error || ''), back.status + ' ' + back.said.slice(0, 160));
    check('A5 no till was made for it', (await rowOf(t3.deviceId)).tills === 0);
    const code = (await q1(`select tablet_code_make($1, $2, null) as r`, [tid, store])).r;
    const byCode = await call('POST', '/devices/redeem', undefined, { code: code.code, deviceId: t3.deviceId, tablet: 'tablet-kept' });
    const unused = await q1(`select used_at from tablet_codes where id = $1`, [code.id]);
    check('A5 nor with a code, which stays to be used', byCode.status === 409 && !!byCode.json && byCode.json.why === 'removed' && unused.used_at === null, byCode.status + ' ' + byCode.said.slice(0, 120));
    const fresh = await call('POST', '/devices/register', owner.bearer, till('T3'));
    check('A5 cleared, the tablet has a new id and is set up, under the number that was freed', fresh.status === 200 && !!fresh.json && fresh.json.lastReceiptSeq === 0, fresh.status + ' ' + fresh.said.replace(/[0-9a-f]{64}/g, '<key>').slice(0, 120));

    // A6 a till's key ended with a login: only one that may set up tills, as one is given
    const key2b = `Device ${t2.deviceId}:${newKey.json && newKey.json.syncKey}`;
    const cashierEnds = await call('DELETE', `/devices/key?deviceId=${t2.deviceId}`, cashier.bearer);
    const kept = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, key2b);
    check('A6 a login that may not set up tills cannot end a till\'s key, and is told whose can', cashierEnds.status === 403 && !!cashierEnds.json && /manager/i.test(cashierEnds.json.error || ''), cashierEnds.status + ' ' + cashierEnds.said.slice(0, 120));
    check('A6 and the till goes on syncing with it', kept.status === 200, String(kept.status));
    const managerEnds = await call('DELETE', `/devices/key?deviceId=${t2.deviceId}`, manager.bearer);
    const ended = await call('GET', `/sync/pull?storeId=${store}&cursor=0&limit=5`, key2b);
    check('A6 a manager\'s login ends it, and it opens nothing more', managerEnds.status === 200 && !!managerEnds.json && managerEnds.json.ended === true && ended.status === 401, managerEnds.status + ' ' + ended.status);
    const freshKey = `Device ${fresh.json && fresh.json.deviceId}:${fresh.json && fresh.json.syncKey}`;
    const signOut = await call('DELETE', '/devices/key', freshKey);
    check('A6 a till signed out ends its own key with the key, whoever set it up', signOut.status === 200 && !!signOut.json && signOut.json.ended === true, signOut.status + ' ' + signOut.said.slice(0, 80));
  } finally {
    await c.query(`delete from platform.removed_tills where tenant_id = $1`, [tid]).catch(() => {});
    await devguard.cleanupPlatform(c, admin, tid).catch(() => {});
    await devguard.cleanupTenant(c, tid);
    await c.end();
    server.close();
  }
  console.log(failures ? `\n${failures} FAILED` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('TEST_FAILED:' + (e.stack || e.message)); process.exit(1); });
