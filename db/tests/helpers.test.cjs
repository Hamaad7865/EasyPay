// helpers.test.cjs — Item 1: asTenant (hello.ts) + withTenant (web/lib/db.ts)
// must scope every call in BEGIN/COMMIT with SET LOCAL ROLE + set_config.
// Compiles the real TS sources, then drives both helpers with two tenants.
// Usage: node db/tests/helpers.test.cjs
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

function loadEnv(file) {
  const env = {};
  const strip = (v) => { v = v.trim(); if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1); return v; };
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim(); if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('='); env[t.slice(0, i).trim()] = strip(t.slice(i + 1));
  }
  return env;
}

let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra !== undefined ? ' ' + extra : ''));
  if (!cond) failures++;
}

(async () => {
  const fileEnv = loadEnv('.env.local');
  process.env.DATABASE_URL = process.env.DATABASE_URL || fileEnv.DATABASE_URL;
  process.env.DATABASE_URL_UNPOOLED = process.env.DATABASE_URL_UNPOOLED || fileEnv.DATABASE_URL_UNPOOLED;

  // compile the real helpers (not copies)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helpers-'));
  console.log('compiling helpers...');
  execSync(`npx -y -p typescript@5.7.2 tsc --outDir ${dir} --module commonjs --target es2022 --moduleResolution node --esModuleInterop --skipLibCheck hello.ts web/lib/db.ts`, { stdio: 'pipe' });
  // compiled output lives in a temp dir; point resolution at the repo's node_modules
  process.env.NODE_PATH = path.join(process.cwd(), 'node_modules');
  require('module').Module._initPaths();
  const { asTenant } = require(path.join(dir, 'hello.js'));
  const db = require(path.join(dir, 'web', 'lib', 'db.js'));
  // the back office's helper takes whose transaction it is, with the branches (0160); every one of them here
  const withTenant = db.withTenant && ((t, fn) => db.withTenant(db.everyBranch(t), fn));
  if (typeof asTenant !== 'function' || typeof withTenant !== 'function') throw new Error('helpers did not export');

  const { Client } = require('pg');
  const devguard = require('./require-dev.cjs');
  const strip2 = (v) => { v = v.trim(); if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1); return v; };
  const cs = strip2(String(process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL));
  const admin = new Client({ connectionString: cs, ssl: { require: true } });
  await admin.connect();
  devguard.requireDev(devguard.envMap());
  const A = crypto.randomUUID(), B = crypto.randomUUID();
  await admin.query(`insert into tenants (id, tenant_id, name) values ('${A}','${A}','H-A'), ('${B}','${B}','H-B')`);

  for (const [name, helper, call] of [
    ['asTenant', asTenant, (q) => q],
    ['withTenant', withTenant, (c) => c.query.bind(c)],
  ]) {
    // T1: write under A, read back under A
    let wrote = false;
    try {
      await helper(A, async (ctx) => {
        const q = call(ctx);
        await q(`insert into categories (tenant_id, name) values ('${A}','Cat-${name}')`);
        return [];
      });
      wrote = true;
    } catch (e) { console.log(`  (${name} write threw: ` + e.message + ')'); }
    check(`${name}: write under tenant A succeeds`, wrote);
    const seen = await helper(A, (ctx) => call(ctx)(`select name from categories`).then((r) => r.rows));
    check(`${name}: A reads own row`, seen.some((r) => r.name === `Cat-${name}`), JSON.stringify(seen.map((r) => r.name)));
    // T2: B must not see A's row
    const seenB = await helper(B, (ctx) => call(ctx)(`select name from categories`).then((r) => r.rows));
    check(`${name}: B does not see A's row`, !seenB.some((r) => r.name === `Cat-${name}`));
    // T3: throw mid-call rolls everything back
    let threw = false;
    try {
      await helper(A, async (ctx) => {
        const q = call(ctx);
        await q(`insert into categories (tenant_id, name) values ('${A}','Temp-${name}')`);
        throw new Error('boom');
      });
    } catch (e) { threw = e.message === 'boom'; }
    const after = await helper(A, (ctx) => call(ctx)(`select name from categories`).then((r) => r.rows));
    check(`${name}: mid-call throw rolls back`, threw && !after.some((r) => r.name === `Temp-${name}`));
  }

  // T4: 50 interleaved calls across both tenants — no call ever sees the
  // other tenant's rows even with pool multiplexing underneath.
  for (const [name, helper, call] of [
    ['asTenant', asTenant, (q) => q],
    ['withTenant', withTenant, (c) => c.query.bind(c)],
  ]) {
    const jobs = [];
    for (let i = 0; i < 50; i++) {
      const T = i % 2 === 0 ? A : B;
      const tag = i % 2 === 0 ? 'IA' : 'IB';
      jobs.push((async () => {
        const mine = `Mix-${name}-${tag}-${i}`;
        await helper(T, async (ctx) => {
          const q = call(ctx);
          await q(`insert into categories (tenant_id, name) values ('${T}','${mine}')`);
          return [];
        });
        const rows = await helper(T, (ctx) => call(ctx)(`select name from categories`).then((r) => r.rows));
        const names = rows.map((r) => r.name);
        if (!names.includes(mine)) throw new Error(`${name} lost own row ${mine}`);
        const foreign = names.filter((n) => n.startsWith(`Mix-${name}-`) && !n.startsWith(`Mix-${name}-${tag}-`));
        if (foreign.length) throw new Error(`${name} saw foreign rows ${foreign.slice(0, 3).join(',')}`);
        return names.length;
      })());
    }
    const counts = await Promise.all(jobs);
    check(`${name}: 50 interleaved calls stay isolated`, counts.every((n) => n > 0));
    const totalA = await helper(A, (ctx) => call(ctx)(`select count(*)::int n from categories`).then((r) => r.rows[0].n));
    const totalB = await helper(B, (ctx) => call(ctx)(`select count(*)::int n from categories`).then((r) => r.rows[0].n));
    // A holds Cat-A + Temp-free rows + 25 mixed; B holds Cat-B + 25 mixed
    check(`${name}: final counts split by tenant`, totalA >= 25 && totalB >= 25, `A=${totalA} B=${totalB}`);
  }

  // T5 (migration 0090): the back office says which client was active, for
  // the admin area's Usage page. After the client's transaction, never in it:
  // a page that only reads runs in a read-only one. The till API's helper says
  // nothing: a till is noted when it syncs (device_heard).
  {
    const readTenant = (t, fn) => db.readTenant(db.everyBranch(t), fn);
    const C = crypto.randomUUID(), D = crypto.randomUUID();
    await admin.query(`insert into tenants (id, tenant_id, name) values ('${C}','${C}','H-C'), ('${D}','${D}','H-D')`);
    const marked = async (t) => (await admin.query(
      `select coalesce(sum(slots), 0)::int as slots from platform.usage_hours where tenant_id = $1 and hour > now() - interval '2 hours'`, [t])).rows[0].slots;
    const read = await readTenant(C, (c) => c.query(`select count(*)::int n from categories`).then((r) => r.rows[0].n));
    // on a Node server the page has its rows before the transaction is closed behind it, and the mark follows that
    for (let i = 0; i < 40 && (await marked(C)) === 0; i++) await new Promise((r) => setTimeout(r, 250));
    check('readTenant: a page that only reads still gets its rows', read === 0, String(read));
    check('readTenant: and its client is noted as active', (await marked(C)) > 0);
    check('withTenant: a client that saved something is noted as active', (await marked(A)) > 0 && (await marked(B)) > 0);
    await asTenant(D, (q) => q(`select count(*)::int n from categories`).then((r) => r.rows));
    check('asTenant: the till API\'s helper notes nobody', (await marked(D)) === 0);
    let threw = false;
    try { await readTenant(C, (c) => c.query(`insert into categories (tenant_id, name) values ('${C}','No')`)); } catch { threw = true; }
    check('readTenant: a write is still refused', threw);
    await admin.query(`delete from tenants where tenant_id in ('${C}','${D}')`);
  }

  for (const t of ['categories', 'tenants']) await admin.query(`delete from ${t} where tenant_id in ('${A}','${B}')`);
  await admin.end();
  console.log(failures === 0 ? 'HELPERS PASS' : `HELPERS FAIL (${failures})`);
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('TEST_FAILED:' + e.message); process.exit(1); });
