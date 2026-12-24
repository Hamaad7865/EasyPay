// page.cjs — opens a back office page without a browser and without a login.
// The page is the real one, compiled from the TypeScript it lives in; only
// what Next and the sign-in give it is stood in for: who is signed in (the
// caller says), and the database connection (the caller's own, inside the
// caller's transaction, as the tenant's role). So a page that nobody can
// open on dev without an account still has its own queries run, and what it
// would show can be read.
//   const { open, code, text, rowsOf, stats } = require('./page.cjs');
//   const html = await open(client, ctx, '/backoffice/reports/sales', { from: '2026-10-08' });
//   const res = await code(client, ctx, 'app/backoffice/items/export/route.ts').GET(new Request('http://localhost/'));
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', '..', 'web');
const ts = require(path.join(WEB, 'node_modules', 'typescript'));
const React = require(path.join(WEB, 'node_modules', 'react'));
const { renderToStaticMarkup } = require(path.join(WEB, 'node_modules', 'react-dom', 'server'));

function loader(client, ctx, route) {
  // the page's transaction: the tenant's role, the tenant and the branches the login is limited to, as web/lib/db.ts
  // opens one. A page that reads is told which branches there are to see, a change which it may touch (0160).
  const asTenant = (limit) => async (whose, fn) => {
    if (typeof whose !== 'object' || whose.scope === undefined) throw new Error('a page left out the branches its login is limited to');
    if (whose.tenantId !== ctx.tenantId) throw new Error('a page asked for another tenant: ' + whose.tenantId);
    const list = whose.scope ? '{' + whose.scope.join(',') + '}' : '';
    await client.query('SET LOCAL ROLE app_user');
    await client.query(`select set_config('app.tenant_id', $1, true), set_config('app.read_branches', $2, true), set_config('app.write_branches', $3, true)`,
      [whose.tenantId, limit === 'read' ? list : '', limit === 'write' ? list : '']);
    try { return await fn(client); } finally {
      // (after an error in SQL nothing more is asked of this transaction: the caller rolls it back)
      await client.query('RESET ROLE').then(() => client.query(`select set_config('app.read_branches', '', true), set_config('app.write_branches', '', true)`)).catch(() => {});
    }
  };
  const everyBranch = (tenantId) => ({ tenantId, scope: null });
  const icon = () => null;
  const stubs = {
    'next/link': { __esModule: true, default: ({ href, children, prefetch, ...rest }) => React.createElement('a', { href, ...rest }, children), useLinkStatus: () => ({ pending: false }) },
    'next/navigation': {
      usePathname: () => route, useRouter: () => ({ push() {}, refresh() {}, replace() {} }), useSearchParams: () => new URLSearchParams(),
      redirect: (to) => { throw new Error('redirect ' + to); }, notFound: () => { throw new Error('not found'); }, unstable_rethrow() {},
    },
    'next/cache': { revalidatePath() {} },
    // the branch picked in the back office (web/lib/branch.ts): the caller says which with ctx.branch
    'next/headers': {
      cookies: async () => ({ get: (k) => (k === 'bo-branch' && ctx.branch ? { value: ctx.branch } : undefined), set() {} }),
      // a request as it reaches easypaypos.com (the EasyPay in Claude page shows its own address)
      headers: async () => new Map([['host', 'easypaypos.com'], ['x-forwarded-proto', 'https']]),
    },
    '@/lib/tenant': {
      tenantContext: async () => ctx, requirePerm: async () => ctx, isSuspended: () => false, isLimited: (c) => c.scope !== null,
      onlyFor: async (mode) => { if (ctx.mode !== mode) throw new Error('not found'); return ctx; },
    },
    '@/lib/db': {
      readTenant: asTenant('read'), withTenant: asTenant('write'), everyBranch, readShared: (whose, fn) => asTenant('read')(everyBranch(whose.tenantId), fn),
      branchRefusal: (e) => (e?.message === 'company-only' ? 'Every branch shares this. Only a login that works at every branch can change it. Nothing was changed.'
        : e?.message === 'other-branch' ? 'That belongs to a branch you do not work at. Nothing was changed.' : null),
      ask: (sql, params) => client.query(sql, params),
    },
    'lucide-react': new Proxy({}, { get: () => icon }),
  };
  const cache = {};
  const resolve = (base) => {
    for (const ext of ['.ts', '.tsx']) if (fs.existsSync(base + ext)) return base + ext;
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    throw new Error('cannot resolve ' + base);
  };
  function load(file) {
    if (cache[file]) return cache[file].exports;
    const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
      fileName: file,
    }).outputText;
    const mod = { exports: {} };
    cache[file] = mod;
    const req = (name) => {
      if (stubs[name]) return stubs[name];
      if (name === 'react' || name === 'react-dom' || name.startsWith('react/') || name.startsWith('react-dom/')) return require(path.join(WEB, 'node_modules', name));
      if (name.startsWith('@/')) return load(resolve(path.join(WEB, name.slice(2))));
      if (name.startsWith('.')) return name.endsWith('.css') ? {} : load(resolve(path.join(path.dirname(file), name)));
      if (name === 'pg') return {};
      if (name.startsWith('node:')) return require(name);
      // what moves on a page is drawn as it starts: the real library, which renders on a server as Next has it do
      if (name === 'framer-motion' || name === 'qrcode-generator' || name === 'pdf-lib') return require(path.join(WEB, 'node_modules', name));
      throw new Error('an import this test has no stand-in for: ' + name + ' in ' + file);
    };
    new Function('require', 'module', 'exports', js)(req, mod, mod.exports);
    return mod.exports;
  }
  return load;
}

// The page at `href` (as the menu links to it), for the person `ctx`:
// { tenantId, employeeId, mode, ... }. `sp` are the address's ?parameters,
// `params` the [id] parts of a page that has them (then `file` names it).
const whoOf = (ctx) => ({ userId: 'test', role: 'Owner', status: 'active', statusReason: null, tenantName: 'Test', employeeName: 'Owner', scope: null, ...ctx });
async function open(client, ctx, href, sp = {}, { params, file } = {}) {
  const who = whoOf(ctx);
  const load = loader(client, who, href);
  const Page = load(path.join(WEB, 'app', file ?? href.replace(/^\//, ''), 'page.tsx')).default;
  const props = { searchParams: Promise.resolve(sp) };
  if (params) props.params = Promise.resolve(params);
  // a page may hand over to another async server component (Next resolves those; a static render cannot)
  let el = await Page(props);
  while (el && typeof el.type === 'function' && el.type.constructor.name === 'AsyncFunction') el = await el.type(el.props);
  return renderToStaticMarkup(el);
}

// The server action a page's form was given, by the name of its function: a page keeps them beside itself and exports
// none. Null when the page draws no such form for this person.
async function element(client, ctx, href, action, { params, file } = {}) {
  const who = whoOf(ctx);
  const el = await loader(client, who, href)(path.join(WEB, 'app', file ?? href.replace(/^\//, ''), 'page.tsx')).default({ searchParams: Promise.resolve({}), params: Promise.resolve(params ?? {}) });
  const find = (x) => {
    if (Array.isArray(x)) { for (const y of x) { const f = find(y); if (f) return f; } return null; }
    if (!x || typeof x !== 'object' || !x.props) return null;
    if (typeof x.props.action === 'function' && x.props.action.name === action) return x.props.action;
    return find(x.props.children);
  };
  return find(el);
}

// what a page says, without its markup
const text = (html) => {
  // a script or style block goes with what is in it, over as many lines as it has; and again
  // until none is left, because taking one out can bring the two halves of another together
  let says = html.replace(/<!-- -->/g, ''), before;
  do { before = says; says = says.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/g, ''); } while (says !== before);
  // &amp; last: a page that says &quot; is written &amp;quot;, and unescaped first it would be read as "
  return says.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
};
// each table row as "cell | cell | cell"
const rowsOf = (html) => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map((c) => text(c[1])).join(' | '));
// the figures at the top of a report, as "label: value"
const stats = (html) => [...html.matchAll(/<div class="stat-label">(.*?)<\/div><div class="stat-value"[^>]*>(.*?)<\/div>/g)].map((m) => text(m[1]) + ': ' + text(m[2]));

// Any other module of the back office, with the same stand-ins as a page: a download's GET, a form's action, a
// helper of web/lib. `file` is its path under web/, as 'app/backoffice/items/export/route.ts'.
const code = (client, ctx, file) => loader(client, whoOf(ctx), '/' + file)(path.join(WEB, file));

module.exports = { open, code, text, rowsOf, stats, element };
