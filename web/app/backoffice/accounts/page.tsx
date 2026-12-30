import Link from "next/link";
import { notFound } from "next/navigation";
import { BookUser, FileText } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readShared } from "@/lib/db";
import { loadSettings, money } from "@/lib/settings";
import { canView, clock, fmtDay, lists } from "@/lib/report";
import { FLAG } from "@/lib/accounts";
import { matches, openDocs, overdueLabel, owing, sumOwed, whoOwes, type Debtor } from "@/lib/owed";
import { Empty, Flash, one, PageHead, type Search } from "../ui";
import { Stat } from "../reports/parts";
import { Submit } from "../busy";
import { Glide } from "../eu/glide";
import { BillLink, BillPopup, readOpened } from "./opened";

// A shop's customer accounts (migration 0114), as Carfectionist's
// Reconciliation: who owes the shop, how old each debt is, and what looks
// wrong, with a PDF of it to print. Their open invoices (0159) count beside
// their bills. This page only shows: an account is paid at a till, or on the
// customer's own page with Settle account.

const PATH = "/backoffice/accounts";

type Over = { id: string; number: string; day: string; owed: string; customer_id: string | null; name: string | null; store_id: string };
type Flagged = { kind: "bill" | "payment"; id: string; number: string; at: string; amount: string; customer_id: string | null; name: string | null; store_id: string; flags: { why: string; bill?: string }[] };

export default async function AccountsPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  if (ctx.mode !== "retail") notFound();
  const tab = one(sp.tab) === "exceptions" ? "exceptions" : "owed";
  const q = one(sp.q).trim().slice(0, 60);
  const d = await readShared(ctx, async (c) => {
    const may = await canView(c, ctx.employeeId);
    const s = await loadSettings(c, ctx.tenantId);
    const paid = (await c.query(`select has_feature($1, 'accounts') as ok`, [ctx.tenantId])).rows[0].ok as boolean;
    if (!may) return { may, s, paid, owed: [] as Debtor[], over: [] as Over[], flagged: [] as Flagged[], tz: (await lists(c, ctx.tenantId)).tz };
    const owed = await whoOwes(c, ctx.tenantId, s.accountDays);
    const over = (
      await c.query(
        `select b.id, b.number, b.day::text as day, account_owed(b) as owed, b.customer_id, cu.name, b.store_id
           from account_bills b left join customers cu on cu.tenant_id = b.tenant_id and cu.id = b.customer_id
          where b.tenant_id = $1 and b.deleted_at is null and (account_owed(b) < 0 or (b.customer_id is null and account_owed(b) <> 0))
          order by b.day desc limit 300`,
        [ctx.tenantId],
      )
    ).rows as Over[];
    const flagged = (
      await c.query(
        `select * from (
           select 'bill' as kind, b.id, b.number, coalesce(r.device_time, b.created_at) as at, b.amount, b.customer_id, cu.name, b.store_id, b.flags
             from account_bills b
             left join receipts r on r.tenant_id = b.tenant_id and r.id = b.id
             left join customers cu on cu.tenant_id = b.tenant_id and cu.id = b.customer_id
            where b.tenant_id = $1 and b.deleted_at is null and jsonb_array_length(b.flags) > 0
           union all
           select 'payment', q.id, q.number, q.device_time, q.amount, q.customer_id, cu.name, q.store_id, q.flags
             from account_payments q left join customers cu on cu.tenant_id = q.tenant_id and cu.id = q.customer_id
            where q.tenant_id = $1 and jsonb_array_length(q.flags) > 0
         ) x order by x.at desc limit 300`,
        [ctx.tenantId],
      )
    ).rows as Flagged[];
    return { may, s, paid, owed, over, flagged, tz: (await lists(c, ctx.tenantId)).tz };
  });
  const m = (v: string | number) => money(Number(v), d.s.decimals);
  const at = clock(d.tz);
  const days = d.s.accountDays;
  const match = (name: string | null, phone?: string | null) => matches(q, name, phone);
  const all = owing(d.owed);
  const shown = all.filter((o) => match(o.name, o.phone));
  const sum = sumOwed(all);
  const overdue = d.owed.filter((o) => o.overdue > 0);
  const late = overdueLabel(days, sum.anyInvoice);
  const exceptions = overdue.length + d.over.length + d.flagged.length;
  const tabHref = (t: string) => `${PATH}?${new URLSearchParams({ ...(t === "exceptions" ? { tab: t } : {}), ...(q ? { q } : {}) })}`;
  // a bill pressed on: its receipt opens over the page
  const here = tabHref(tab).replace(/\?$/, "");
  const mine = (store: string) => ctx.scope === null || ctx.scope.includes(store);
  const asked = one(sp.receipt);
  const opened = d.may ? await readOpened(ctx, asked) : null;
  const who = (id: string | null, name: string | null) => (id ? <Link href={`${PATH}/${id}`}>{name ?? "A customer"}</Link> : <span className={name ? undefined : "muted"}>{name ?? "No customer"}</span>);

  return (
    <div>
      <PageHead title="Accounts" lede="Customers who took goods on account: what each owes, how old it is, and what needs a look. A sale goes on account at a till. It is paid off there, or with Settle account on the customer's page.">
        {d.may && all.length > 0 && (
          <a href={`${PATH}/pdf${q ? `?q=${encodeURIComponent(q)}` : ""}`} target="_blank" rel="noreferrer" className="btn">
            <FileText aria-hidden="true" />
            Print who owes what
          </a>
        )}
        <Link href="/backoffice/settings" className="btn-quiet">Account settings</Link>
      </PageHead>
      <Flash sp={sp} />
      {!d.paid && (
        <div className="note">
          <strong>Customer accounts are an extra for this shop.</strong>Ask EasyPay to add them. Bills already on account stay here and can still be paid.
        </div>
      )}
      {!d.may ? (
        <Empty icon={BookUser} title="Not for this login">Accounts are shown to those allowed to see reports.</Empty>
      ) : (
        <>
          <form method="get" className="inline" style={{ marginBottom: 14 }}>
            {tab === "exceptions" && <input type="hidden" name="tab" value="exceptions" />}
            <Glide as="span" className="seg" style={{ marginRight: 12 }}>
              <Link href={tabHref("owed")} className={tab === "owed" ? "on" : undefined}>Owed</Link>
              <Link href={tabHref("exceptions")} className={tab === "exceptions" ? "on" : undefined}>
                Exceptions{exceptions > 0 ? ` (${exceptions})` : ""}
              </Link>
            </Glide>
            <input name="q" defaultValue={q} placeholder="Customer or phone" aria-label="Find a customer" />
            <Submit className="btn-quiet btn-sm">Find</Submit>
          </form>
          {tab === "owed" ? (
            <>
              <div className="stats three">
                <Stat label="Total owed" value={m(sum.total)} />
                <Stat label="Customers owing" value={String(all.length)} />
                <Stat label={late} value={m(sum.overdue)} note={overdue.length ? `${overdue.length} ${overdue.length === 1 ? "customer" : "customers"}` : "Nothing overdue"} />
              </div>
              {shown.length === 0 ? (
                <Empty icon={BookUser} title={q ? `Nobody owing matches “${q}”` : "Nobody owes the shop"}>
                  A sale goes on a customer's account with On account on the till's Pay screen, once the sale names a customer.
                </Empty>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th className="num">Open bills</th>
                      <th>Oldest</th>
                      <th className="num">Overdue</th>
                      <th className="num">Balance owed</th>
                      <th>Statement</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((o) => {
                      const open = openDocs(o);
                      const oldest = open[0];
                      const inv = open.filter((x) => x.kind === "invoice").length;
                      return (
                      <tr key={o.key}>
                        <td className="strong">
                          {who(o.customer_id, o.name)}
                          {(o.phone || o.removed) && <span className="sub">{[o.phone, o.removed ? "removed from Customers" : null].filter(Boolean).join(" · ")}</span>}
                        </td>
                        <td className="num">
                          {open.length}
                          {inv > 0 && <span className="sub">{inv} {inv === 1 ? "invoice" : "invoices"}</span>}
                        </td>
                        <td className={oldest?.overdue ? "neg" : undefined}>
                          {oldest ? `${fmtDay(oldest.day)} · ${oldest.age} ${oldest.age === 1 ? "day" : "days"}` : <span className="muted">None open</span>}
                        </td>
                        <td className={o.overdue > 0 ? "num neg" : "num"}>{o.overdue > 0 ? m(o.overdue) : ""}</td>
                        <td className="num strong">
                          {m(o.balance)}
                          {o.paidOver > 0 && <span className="sub">after {m(o.paidOver)} paid over</span>}
                        </td>
                        <td>
                          {o.customer_id && <Link href={`${PATH}/${o.customer_id}/statement`}>Statement</Link>}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>{shown.length} {shown.length === 1 ? "customer" : "customers"}</td>
                      <td className="num">{shown.reduce((a, o) => a + openDocs(o).length, 0)}</td>
                      <td />
                      <td className="num">{m(shown.reduce((a, o) => a + o.overdue, 0))}</td>
                      <td className="num">{m(shown.reduce((a, o) => a + o.balance, 0))}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              )}
            </>
          ) : (
            <>
              <h2>Overdue: unpaid past {days} days{sum.anyInvoice ? ", or an invoice past the day it was due" : ""}</h2>
              {overdue.filter((o) => match(o.name, o.phone)).length === 0 ? (
                <p className="muted">Nothing overdue. Every open bill is within its first {days} days.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>Customer</th><th className="num">Bills overdue</th><th>Since</th><th className="num">Overdue</th></tr>
                  </thead>
                  <tbody>
                    {overdue.filter((o) => match(o.name, o.phone)).map((o) => {
                      const first = o.docs.find((x) => x.overdue);
                      return (
                      <tr key={o.key}>
                        <td className="strong">{who(o.customer_id, o.name)}</td>
                        <td className="num">{o.overdueDocs}</td>
                        <td>{first ? `${fmtDay(first.day)} · ${first.age} days` : ""}</td>
                        <td className="num neg">{m(o.overdue)}</td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              <h2>Paid over, or with no customer</h2>
              {d.over.filter((o) => match(o.name)).length === 0 ? (
                <p className="muted">No bill is paid past what it owed, and every bill names its customer.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>Bill</th><th>Customer</th><th>Day</th><th className="num">Paid over</th></tr>
                  </thead>
                  <tbody>
                    {d.over.filter((o) => match(o.name)).map((o) => (
                      <tr key={o.id}>
                        <td className="strong"><BillLink id={o.id} number={o.number} base={here} mine={mine(o.store_id)} /></td>
                        <td>{who(o.customer_id, o.name)}</td>
                        <td>{fmtDay(o.day)}</td>
                        <td className="num">{Number(o.owed) < 0 ? m(-Number(o.owed)) : <span className="muted">{m(o.owed)} owed, no customer</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <h2>To check</h2>
              {d.flagged.filter((f) => match(f.name)).length === 0 ? (
                <p className="muted">Nothing the server could not square.</p>
              ) : (
                <table>
                  <thead>
                    <tr><th>What</th><th>Customer</th><th>When</th><th className="num">Amount</th><th>Why</th></tr>
                  </thead>
                  <tbody>
                    {d.flagged.filter((f) => match(f.name)).map((f) => (
                      <tr key={f.kind + f.id}>
                        <td className="strong">
                          {f.kind === "bill" ? <BillLink id={f.id} number={f.number} base={here} mine={mine(f.store_id)} /> : f.number}
                          <span className="sub">{f.kind === "bill" ? "Sale on account" : "Account payment"}</span>
                        </td>
                        <td>{who(f.customer_id, f.name)}</td>
                        <td>{at(f.at)}</td>
                        <td className="num">{m(f.amount)}</td>
                        <td>{[...new Set(f.flags.map((x) => (FLAG[x.why] ?? x.why) + (x.bill && f.kind === "payment" ? ` (${x.bill})` : "")))].join("; ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </>
      )}
      <BillPopup asked={d.may ? asked : ""} opened={opened} close={here} />
    </div>
  );
}
