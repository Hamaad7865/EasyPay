import { Contact } from "lucide-react";
import { stillOpen, toPaySql } from "@/lib/deposits";
import { spendable } from "@/lib/credit-notes";
import { tenantContext } from "@/lib/tenant";
import { readShared } from "@/lib/db";
import { act, backTo, Refused, text, uuid } from "@/lib/action";
import { loadSettings, money } from "@/lib/settings";
import { Card, Empty, Flash, PageHead, type Search, startKey, startOf } from "../ui";
import { type Customer, CustomersTable } from "./table";
import { Submit } from "../busy";

const PATH = "/backoffice/customers";

function fields(f: FormData) {
  const name = text(f, "name", 120);
  if (!name) throw new Refused("A customer needs a name.");
  return [name, text(f, "phone", 40) || null, text(f, "email", 120) || null, text(f, "note", 200) || null] as const;
}

// The loyalty card (0128): as typed or scanned, an EasyPay card (EP and ten
// digits) in capitals. Refused when another customer holds it: a scan must
// find one person.
async function cardOf(c: import("pg").PoolClient, tenant: string, f: FormData, id: string | null): Promise<string | null> {
  let card = text(f, "card", 40).trim();
  if (/^ep\d{10}$/i.test(card)) card = card.toUpperCase();
  if (!card) return null;
  const other = (
    await c.query(`select name from customers where tenant_id = $1 and lower(card) = lower($2) and deleted_at is null and ($3::uuid is null or id <> $3::uuid) limit 1`, [tenant, card, id])
  ).rows[0] as { name: string } | undefined;
  if (other) throw new Refused(`Card ${card} is ${other.name}'s already.`);
  return card;
}

async function addCustomer(f: FormData) {
  "use server";
  await act("backoffice.access", PATH, async (c, ctx) => {
    const [name, phone, email, note] = fields(f);
    const card = await cardOf(c, ctx.tenantId, f, null);
    await c.query(`insert into customers (tenant_id, name, phone, email, note, card) values ($1, $2, $3, $4, $5, $6)`, [ctx.tenantId, name, phone, email, note, card]);
    return `${name} added. The tills have them after their next sync.`;
  });
}

async function saveCustomer(f: FormData) {
  "use server";
  await act("backoffice.access", backTo(f, PATH), async (c, ctx) => {
    const [name, phone, email, note] = fields(f);
    const id = uuid(f, "id");
    const card = await cardOf(c, ctx.tenantId, f, id);
    await c.query(`update customers set name = $3, phone = $4, email = $5, note = $6, card = $7 where tenant_id = $1 and id = $2 and deleted_at is null`, [
      ctx.tenantId, id, name, phone, email, note, card,
    ]);
    return `${name} saved.`;
  });
}

// A customer who is removed stays on the orders and receipts they were on.
async function removeCustomer(f: FormData) {
  "use server";
  await act("backoffice.access", backTo(f, PATH), async (c, ctx) => {
    await c.query(`update customers set deleted_at = now() where tenant_id = $1 and id = $2 and deleted_at is null`, [ctx.tenantId, uuid(f, "id")]);
    return "Customer removed. Their past orders are kept.";
  });
}

type Row = {
  id: string; name: string; phone: string | null; email: string | null; note: string | null; orders: number; spent: string;
  // a shop's deposits still open for this customer (0113)
  deposits: { id: string; number: string; status: string; collect_by: string; to_pay: string; owed: string; free: string; over: number }[];
  // what a shop's customer owes on account (0114), less what was paid over
  owes: string;
  // what they have to spend on credit notes (0109)
  credit: string;
  // loyalty points (0128): the balance, the card, and the last receipts that moved points
  points: string; card: string | null;
  history: { number: string; type: string; at: string; earned: string; used: string }[];
};
// Every customer comes down once and the table finds among them as you type.
// A list longer than this is cut, and the table says so.
const MOST = 5000;

export default async function CustomersPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const d = await readShared(ctx, async (c) => {
    const s = await loadSettings(c, ctx.tenantId);
    // a customer's points history (0128) only where points are kept or were
    const loyal = s.loyalty === "on" || (await c.query(`select 1 from receipts where tenant_id = $1 and customer_id is not null limit 1`, [ctx.tenantId])).rowCount! > 0;
    return {
    s,
    loyal,
    rows: (
      await c.query(
        `select cu.id, cu.name, cu.phone, cu.email, cu.note, cu.points, cu.card,
                ${
                  loyal
                    ? `(select coalesce(jsonb_agg(jsonb_build_object('number', h.number, 'type', h.type, 'at', h.created_at, 'earned', h.points_earned, 'used', h.points_used) order by h.created_at desc), '[]'::jsonb)
                         from (select r.number, r.type, r.created_at, r.points_earned, r.points_used from receipts r
                                where r.tenant_id = cu.tenant_id and r.customer_id = cu.id and r.deleted_at is null and (r.points_earned <> 0 or r.points_used <> 0)
                                order by r.created_at desc limit 50) h)`
                    : `'[]'::jsonb`
                } as history,
                (select count(*)::int from tickets t where t.tenant_id = cu.tenant_id and t.customer_id = cu.id and t.deleted_at is null) as orders,
                (select coalesce(sum(case when r.type = 'refund' then -r.total else r.total end), 0)
                   from receipts r join tickets t on t.tenant_id = r.tenant_id and t.id = r.ticket_id
                  where r.tenant_id = cu.tenant_id and t.customer_id = cu.id and r.deleted_at is null) as spent,
                ${
                  ctx.mode === "retail"
                    ? `(select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', x.number, 'status', x.status, 'collect_by', x.collect_by::text,
                                 'to_pay', ${toPaySql("x")}, 'owed', x.owed, 'free', deposit_free(x),
                                 'over', greatest(0, deposit_today(x.tenant_id, x.store_id) - x.collect_by)) order by x.collect_by), '[]'::jsonb)
                         from deposits x where x.tenant_id = cu.tenant_id and x.customer_id = cu.id and x.deleted_at is null and ${stillOpen("x")})`
                    : `'[]'::jsonb`
                } as deposits,
                ${
                  ctx.mode === "retail"
                    ? `(select coalesce(sum(account_owed(b)), 0) from account_bills b where b.tenant_id = cu.tenant_id and b.customer_id = cu.id and b.deleted_at is null)`
                    : `0`
                } as owes,
                ${
                  ctx.mode === "retail"
                    ? `(select coalesce(sum(n.balance), 0) from credit_notes n where n.tenant_id = cu.tenant_id and n.customer_id = cu.id and n.deleted_at is null
                          and ${spendable("n", "(now() at time zone coalesce((select timezone from stores where tenant_id = $1 and deleted_at is null order by created_at limit 1), 'UTC'))::date")})`
                    : `0`
                } as credit
           from customers cu
          where cu.tenant_id = $1 and cu.deleted_at is null
          order by lower(cu.name) limit ${MOST + 1}`,
        [ctx.tenantId],
      )
    ).rows as Row[],
    };
  });
  const rows: Customer[] = d.rows.slice(0, MOST).map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone?.trim() || null,
    email: r.email?.trim() || null,
    note: r.note?.trim() || null,
    orders: r.orders,
    spent: Number(r.spent),
    spent_shown: money(Number(r.spent), d.s.decimals),
    // each open deposit in words: what is left to pay and by when, or what is owed back or paid over
    deposits: r.deposits.map((x) => ({
      id: x.id,
      number: x.number,
      words:
        x.status === "open"
          ? `${money(Number(x.to_pay), d.s.decimals)} to pay` + (x.over > 0 ? `, overdue ${x.over} ${x.over === 1 ? "day" : "days"}` : `, collect by ${x.collect_by}`)
          : Number(x.owed) > 0
            ? `${money(Number(x.owed), d.s.decimals)} to give back`
            : `collected, ${money(Number(x.free), d.s.decimals)} paid over`,
      late: x.status === "open" && x.over > 0,
    })),
    owes: Number(r.owes),
    owes_shown: money(Math.abs(Number(r.owes)), d.s.decimals),
    credit: Number(r.credit),
    credit_shown: money(Number(r.credit), d.s.decimals),
    points: Number(r.points),
    points_shown: (Number(r.points) < 0 ? "-" : "") + money(Math.abs(Number(r.points)), d.s.decimals),
    card: r.card?.trim() || null,
    // what each receipt did to the points, in words: a sale earns and uses, a refund takes back and gives back
    history: r.history.map((h) => {
      const e = Number(h.earned), u = Number(h.used);
      const said = h.type === "refund"
        ? [e < 0 ? `${money(-e, d.s.decimals)} taken back` : "", u < 0 ? `${money(-u, d.s.decimals)} given back` : ""]
        : [e > 0 ? `${money(e, d.s.decimals)} earned` : "", u > 0 ? `${money(u, d.s.decimals)} used` : ""];
      return { number: h.number, at: String(h.at).slice(0, 10), words: said.filter(Boolean).join(", ") };
    }),
  }));
  const start = startOf(sp, "q", "seen", "sort", "open");
  return (
    <div>
      <PageHead
        title="Customers"
        lede={
          ctx.mode === "retail"
            ? "The people the shop knows by name. A cashier puts one on a sale with Add customer on the Sell screen; their name then prints on the receipt. They can be added here or on the till."
            : "The people the restaurant knows by name. A cashier puts one on an order with Assign customer; their name then prints on the bill and the receipt. They can be added here or on the till."
        }
      />
      <Flash sp={sp} />
      <Card title="Add a customer">
        <form action={addCustomer} className="bo-toolbar" style={{ margin: 0 }}>
          <input name="name" placeholder="Name" required maxLength={120} />
          <input name="phone" placeholder="Phone" maxLength={40} />
          <input name="email" placeholder="Email" maxLength={120} />
          <input name="note" placeholder="Note (allergies, what they like)" maxLength={200} />
          <input name="card" placeholder="Loyalty card (optional)" maxLength={40} />
          <Submit>Add</Submit>
        </form>
      </Card>
      {d.rows.length === 0 ? (
        <Empty icon={Contact} title="No customers yet">Add the first one above, or from the till.</Empty>
      ) : (
        <CustomersTable key={startKey(sp, start)} rows={rows} capped={d.rows.length > MOST} start={start} save={saveCustomer} remove={removeCustomer} shop={ctx.mode === "retail"} loyal={d.loyal} />
      )}
    </div>
  );
}
