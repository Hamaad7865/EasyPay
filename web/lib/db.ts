import { Client, Pool, type PoolClient, type QueryResult } from "pg";

// Where the back office runs decides how it holds its connections.
//
// On a Node server (next dev, next start) there is one pool for the whole
// server. It is kept on globalThis so the dev server's reloads reuse it
// instead of leaving a pool behind at every change.
//
// A connection takes about seven round trips to open (TCP, TLS, sign-in). It
// used to be closed after ten idle seconds, so most clicks in the back office
// paid for a new one. It is now kept for five minutes; a keep-alive tells the
// two ends when the other has gone.
//
// On Cloudflare Workers (the deployed back office) a connection cannot be
// kept from one request to the next: the platform ties it to the request
// that opened it, and using it from another fails. So there is no pool
// there. Each question opens its own connection and closes it when it has
// its answer; the Worker is placed beside the database, where opening one
// costs little.
//
// `pipeline`: questions put to one connection without waiting for each other
// (a Promise.all of c.query) go out together and their answers come back
// together, one round trip for all of them. The database still answers them
// in the order they were asked, inside the same transaction; code that waits
// for each answer before asking the next is not changed by it.
const g = globalThis as unknown as { __easypayPool?: Pool };

const onWorkers = typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

function pool(): Pool {
  if (!g.__easypayPool) {
    const made = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 5 * 60_000, keepAlive: true, pipeline: true });
    // A connection the server closed while it sat idle is dropped by the pool;
    // without a listener that event would stop the whole server.
    made.on("error", () => {});
    g.__easypayPool = made;
  }
  return g.__easypayPool;
}

// One connection of its own, for one question or one transaction (Workers).
async function own(): Promise<Client> {
  const client = new Client({ connectionString: process.env.DATABASE_URL, pipeline: true });
  // a connection the database drops must not take the request down with it
  client.on("error", () => {});
  await client.connect();
  return client;
}
const shut = (client: Client) => client.end().catch(() => {});

// What asks a question outside a restaurant's transaction: the pool itself on
// a Node server, and on Workers something that opens a connection for each.
type Asker = { query: (sql: string, params?: unknown[]) => Promise<QueryResult> };

const perQuestion: Asker = {
  async query(sql, params = []) {
    const client = await own();
    try {
      return await client.query(sql, params);
    } finally {
      await shut(client);
    }
  },
};

export function db(): Asker {
  return onWorkers ? perQuestion : pool();
}

// The connection was gone (closed by the database while idle, or the network
// dropped): nothing was run on it, so the same thing can be tried on a new one.
function gone(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null;
  const msg = err?.message ?? "";
  return (
    ["ECONNRESET", "EPIPE", "ETIMEDOUT", "57P01", "57P02", "57P03", "08003", "08006"].includes(err?.code ?? "") ||
    /Connection terminated|connection is closed|Client has encountered a connection error|terminating connection/i.test(msg)
  );
}

// One query outside a restaurant's transaction (the sign-in lookups).
export async function ask(sql: string, params: unknown[] = []) {
  try {
    return await db().query(sql, params);
  } catch (e) {
    if (!gone(e)) throw e;
    return await db().query(sql, params);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Whose transaction it is: the account, and the branches the login is limited
// to (null is every branch). The signed-in person's context is one of these,
// so a page passes `ctx`. It is an object and not the account's id so that
// nobody can leave the branches out without saying so.
export type Scoped = { tenantId: string; scope: string[] | null };
// what is not done for a login of the account: EasyPay's own admin area
export const everyBranch = (tenantId: string): Scoped => ({ tenantId, scope: null });

// A connection held for one transaction, and how it is given back: to the
// pool on a Node server (dropped instead if it broke), closed on Workers.
type Held = { client: PoolClient; done: (broken?: boolean) => Promise<void> };

async function take(): Promise<Held> {
  if (onWorkers) {
    const client = await own();
    // the pages take a pool's client; one of its own asks the same questions the same way
    return { client: client as unknown as PoolClient, done: () => shut(client) };
  }
  const client = await pool().connect();
  return {
    client,
    done: async (broken) => {
      client.release(broken);
    },
  };
}

// A connection with the restaurant's transaction open on it. BEGIN, the role
// and the tenant go in ONE round trip instead of three: they are sent together
// as plain text, which takes no bind parameters, so the tenant id is written
// into the statement, and only ever as the uuid it is checked to be.
//
// A login that works at some of the account's branches carries them here
// (migration 0160). A page that reads is told which rows there are to see; a
// change is told which it may touch. Not both on both: the stock engine reads
// every branch to keep a product's total right.
async function begin({ tenantId, scope }: Scoped, readOnly: boolean): Promise<Held> {
  if (!UUID.test(tenantId)) throw new Error("Not a tenant id.");
  if (scope && !scope.every((id) => UUID.test(id))) throw new Error("Not a branch id.");
  const limit = scope ? `, set_config('${readOnly ? "app.read_branches" : "app.write_branches"}', '{${scope.join(",")}}', true)` : "";
  const opening = `BEGIN${readOnly ? " READ ONLY" : ""}; SET LOCAL ROLE app_user; SELECT set_config('app.tenant_id', '${tenantId}', true)${limit}`;
  for (let attempt = 0; ; attempt++) {
    const held = await take();
    try {
      await held.client.query(opening);
      return held;
    } catch (e) {
      await held.done(true);
      if (attempt > 0 || !gone(e)) throw e;
    }
  }
}

// Which five minutes each client was last noted in by this server. The admin
// area's Usage page estimates which client kept the database awake from one
// mark for a client in each five-minute slot it was active in (migration
// 0090), so a client is noted once per slot here and the rest of its requests
// ask nothing extra.
const noted = new Map<string, number>();

// Says the client was active, on the connection its transaction has just
// closed on: the role is the owner's again by then, the only one that may
// say so. After the transaction and never in it, since a page that only reads
// runs in a read-only one. Never in the way of a page: a mark that fails is
// dropped.
async function note(client: PoolClient, tenantId: string): Promise<void> {
  const slot = Math.floor(Date.now() / 300_000);
  if (noted.get(tenantId) === slot) return;
  noted.set(tenantId, slot);
  try {
    await client.query("select platform.usage_mark($1::uuid)", [tenantId]);
  } catch {
    noted.delete(tenantId);
  }
}

// Tenant-stamped transaction: least-privilege role + GUC (spec 4.2.3).
// Callers pass the context from the session lookup, never from the client.
// One explicit transaction: SET LOCAL only lives inside a txn block, and a
// throw in fn rolls everything back. SET LOCAL ROLE needs no RESET.
// This is the one for anything that WRITES: it waits for the COMMIT, so
// "saved" is only said once it is.
export async function withTenant<T>(
  whose: Scoped,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const held = await begin(whose, false);
  try {
    const out = await fn(held.client);
    await held.client.query("COMMIT");
    await note(held.client, whose.tenantId);
    await held.done();
    return out;
  } catch (e) {
    try {
      await held.client.query("ROLLBACK");
      await held.done();
    } catch {
      await held.done(true);
    }
    throw e;
  }
}

// The same for a page that only READS. The transaction is read-only, so the
// database itself refuses a write slipped in here, and since nothing was
// written there is nothing to wait for at the end: on a Node server the page
// gets its rows and the transaction is closed behind it, a round trip sooner.
// On Workers nothing may be left running once the answer has gone out, so
// the close is waited for there.
export async function readTenant<T>(
  whose: Scoped,
  fn: (c: PoolClient) => Promise<T>,
): Promise<T> {
  const held = await begin(whose, true);
  const end = (how: "COMMIT" | "ROLLBACK") =>
    held.client
      .query(how)
      .then(() => note(held.client, whose.tenantId))
      .then(
        () => held.done(),
        () => held.done(true),
      );
  try {
    const out = await fn(held.client);
    const closing = end("COMMIT");
    if (onWorkers) await closing;
    return out;
  } catch (e) {
    const closing = end("ROLLBACK");
    if (onWorkers) await closing;
    throw e;
  }
}

// A page about what the whole company shares: a customer's account, deposits
// and credit notes add up over every branch, so a limited login reads them
// whole. Only for those pages, and never beside another branch's sales.
export const readShared = <T>(whose: Scoped, fn: (c: PoolClient) => Promise<T>): Promise<T> => readTenant(everyBranch(whose.tenantId), fn);

// A transaction of the owner's: EasyPay's own admin area, where one change is several steps that all happen or none
// does. Nothing limits what it touches, so it is for /admin alone, and everything in it names the client it is about.
export async function withOwner<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const held = await take();
    try {
      await held.client.query("BEGIN");
    } catch (e) {
      await held.done(true);
      if (attempt > 0 || !gone(e)) throw e;
      continue;
    }
    try {
      const out = await fn(held.client);
      await held.client.query("COMMIT");
      await held.done();
      return out;
    } catch (e) {
      try {
        await held.client.query("ROLLBACK");
        await held.done();
      } catch {
        await held.done(true);
      }
      throw e;
    }
  }
}

// What the database says when a limited login reaches past its branches
// (migration 0160), in the words the person reads; null for anything else.
export function branchRefusal(e: unknown): string | null {
  const said = e instanceof Error ? e.message : "";
  if (said === "company-only") return "Every branch shares this. Only a login that works at every branch can change it. Nothing was changed.";
  if (said === "other-branch") return "That belongs to a branch you do not work at. Nothing was changed.";
  return null;
}
