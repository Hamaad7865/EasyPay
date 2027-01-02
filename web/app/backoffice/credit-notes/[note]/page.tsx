import Link from "next/link";
import { notFound } from "next/navigation";
import { tenantContext } from "@/lib/tenant";
import { readShared } from "@/lib/db";
import { act, Refused, text, UUID, uuid } from "@/lib/action";
import { loadSettings, money } from "@/lib/settings";
import { clock, fmtDay, lists } from "@/lib/report";
import { endNote, nameNote, storyOf } from "@/lib/credit-notes";
import { Card, Flash, one, PageHead, type Search } from "../../ui";
import { Stat } from "../../reports/parts";
import { Submit } from "../../busy";

// One credit note: where it came from, each sale it paid for, what is left.
// From here it gets its customer's name, another last day, or is cancelled;
// what it is worth is changed by nobody.

const PATH = "/backoffice/credit-notes";
const pageOf = (f: FormData) => `${PATH}/${uuid(f, "id")}`;

// a refusal of web/lib/credit-notes.ts, or of credit_note_void, in words
const SAYS: [string, string][] = [
  ["note-closed", "That note was already used up or cancelled."],
  ["bad-note", "That note no longer exists. Reload the page."],
  ["bad-customer", "That customer is no longer in Customers."],
  ["bad-day", "The last day is today or later, and within ten years."],
];
const inWords = (e: unknown): never => {
  const m = e instanceof Error ? e.message : "";
  const said = SAYS.find(([k]) => m.includes(k));
  if (said) throw new Refused(said[1]);
  throw e;
};

async function voidNote(f: FormData) {
  "use server";
  await act("settings.device", pageOf(f), async (c, ctx) => {
    const reason = text(f, "reason", 200);
    if (reason.length < 3) throw new Refused("Say why the note is cancelled.");
    await c.query(`select credit_note_void($1, $2, $3, $4)`, [ctx.tenantId, ctx.employeeId, uuid(f, "id"), reason]).catch(inWords);
    return "The credit note was cancelled. It can no longer be spent; what issued it stands.";
  });
}

async function saveEnd(f: FormData) {
  "use server";
  await act("settings.device", pageOf(f), async (c, ctx) => {
    const day = text(f, "valid_to", 10);
    if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))) throw new Refused("That is not a day.");
    const { tz } = await lists(c, ctx.tenantId);
    await endNote(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, uuid(f, "id"), day || null, tz).catch(inWords);
    return (day ? `The note can be spent until ${fmtDay(day)}.` : "The note no longer ends.") + " The tills know after their next sync; a slip already printed shows the old day.";
  });
}

async function saveName(f: FormData) {
  "use server";
  await act("settings.device", pageOf(f), async (c, ctx) => {
    const customer = text(f, "customer", 40) ? uuid(f, "customer") : null;
    await nameNote(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, uuid(f, "id"), customer, true).catch(inWords);
    return customer ? "The note has its customer's name. The tills know after their next sync." : "The name was taken off the note.";
  });
}

export default async function CreditNotePage({ params, searchParams }: { params: Promise<{ note: string }>; searchParams: Search }) {
  const { note } = await params;
  const sp = await searchParams;
  const ctx = await tenantContext();
  if (ctx.mode !== "retail" || !UUID.test(note)) notFound();
  const who = one(sp.who).trim().slice(0, 60);
  const digits = who.replace(/\D/g, "");
  const d = await readShared(ctx, async (c) => {
    const l = await lists(c, ctx.tenantId);
    return {
      l,
      s: await loadSettings(c, ctx.tenantId),
      n: await storyOf(c, ctx.tenantId, l.tz, note),
      may: (await c.query(`select has_perm($1, 'settings.device') as ok`, [ctx.employeeId])).rows[0].ok as boolean,
      people: who
        ? ((
            await c.query(
              `select id, name, phone from customers where tenant_id = $1 and deleted_at is null
                  and (name ilike '%' || $2 || '%' or ($3 <> '' and regexp_replace(phone, '\\D', '', 'g') like '%' || $3 || '%')) order by lower(name) limit 8`,
              [ctx.tenantId, who, digits.length >= 3 ? digits : ""],
            )
          ).rows as { id: string; name: string; phone: string | null }[])
        : [],
    };
  });
  const n = d.n;
  if (!n) notFound();
  const at = clock(d.l.tz);
  const m = (v: number) => money(v, d.s.decimals);
  const mine = (store: string) => ctx.scope === null || ctx.scope.includes(store);
  const receipt = (number: string, store: string) => (mine(store) ? <Link href={`/backoffice/receipts?q=${encodeURIComponent(number)}`}>{number}</Link> : number);
  const many = d.l.stores.length > 1;
  const live = n.status === "open" && n.balance > 0;
  const state = n.status === "void" ? "Cancelled" : n.status === "used" || n.balance === 0 ? "Used up" : n.expired ? "Expired" : "Can be spent";
  const today = new Date().toLocaleDateString("en-CA", { timeZone: d.l.tz });
  // a name is asked for when there is none, or when it is being changed
  const naming = d.may && n.status === "open" && (!n.customer_id || one(sp.name) === "change" || who !== "");
  const here = `${PATH}/${n.id}`;
  return (
    <div>
      <PageHead title={n.number} lede={[`Issued ${at(n.created_at)}`, many ? n.branch : null, n.issued_by ? `by ${n.issued_by}` : null].filter(Boolean).join(" · ")}>
        <Link href={PATH} className="btn-quiet">All credit notes</Link>
      </PageHead>
      <Flash sp={sp} />
      <div className="stats">
        <Stat label="Left to spend" value={m(live && !n.expired ? n.balance : 0)} note={live && n.expired ? `${m(n.balance)} was left when it expired` : undefined} />
        <Stat label="Value when issued" value={m(n.amount)} />
        <Stat label="State" value={state} note={n.status === "void" ? [n.void_reason, n.voided_by, n.voided_at && at(n.voided_at)].filter(Boolean).join(" · ") : undefined} />
        <Stat label="Last day" value={n.valid_to ? fmtDay(n.valid_to) : "Does not end"} />
      </div>
      <Card
        title="Customer"
        lede={n.customer_id ? [n.customer, n.phone].filter(Boolean).join(" · ") : "This note names nobody: whoever holds the slip can spend it. With a name it counts in that customer's credit, and the till offers it on their next sale."}
        action={n.customer_id ? <Link href={`/backoffice/customers/${n.customer_id}`} className="btn-quiet">Their page</Link> : undefined}
      >
        {d.may && n.customer_id && n.status === "open" && !naming && <Link href={`${here}?name=change`}>Change the name</Link>}
        {naming && (
          <>
            <form method="get" className="inline">
              {n.customer_id && <input type="hidden" name="name" value="change" />}
              <input name="who" defaultValue={who} placeholder="Name or phone" aria-label="Find the customer" required />
              <Submit className="btn-quiet btn-sm">Find</Submit>
            </form>
            {who && d.people.length === 0 && <p className="muted">Nobody in Customers matches “{who}”. <Link href="/backoffice/customers">Add them</Link> first.</p>}
            {d.people.map((p) => (
              <form key={p.id} action={saveName} className="inline" style={{ marginTop: 8 }}>
                <input type="hidden" name="id" value={n.id} />
                <input type="hidden" name="customer" value={p.id} />
                <span><strong>{p.name}</strong>{p.phone && <span className="muted"> · {p.phone}</span>}</span>
                {p.id === n.customer_id ? <span className="muted">on the note now</span> : <Submit className="btn-quiet btn-sm">Put on this note</Submit>}
              </form>
            ))}
            {n.customer_id && (
              <form action={saveName} style={{ marginTop: 10 }}>
                <input type="hidden" name="id" value={n.id} />
                <Submit className="btn-link danger">Take {n.customer ?? "the name"} off this note</Submit>
              </form>
            )}
          </>
        )}
      </Card>
      <Card title="What happened to it" flush>
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>When</th><th>What</th>{many && <th>Branch</th>}<th>By</th><th className="num">Amount</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>{at(n.created_at)}</td>
                <td className="strong">
                  Issued
                  <span className="sub">
                    {n.deposit_no ? <>from deposit <Link href={`/backoffice/deposits?show=all&q=${encodeURIComponent(n.deposit_no)}`}>{n.deposit_no}</Link>, cancelled</>
                      : n.receipt_no ? <>exchange of {receipt(n.receipt_no, n.store_id)}</> : n.refund_no}
                  </span>
                </td>
                {many && <td>{n.branch}</td>}
                <td>{n.issued_by}</td>
                <td className="num">{m(n.amount)}</td>
              </tr>
              {n.spends.map((s) => (
                <tr key={s.id + s.number}>
                  <td>{at(s.at)}</td>
                  <td className="strong">Spent on {receipt(s.number, s.store_id)}<span className="sub">a sale of {m(s.total)}</span></td>
                  {many && <td>{s.branch}</td>}
                  <td>{s.cashier}</td>
                  <td className="num">{m(-s.amount)}</td>
                </tr>
              ))}
              {n.status === "void" && (
                <tr>
                  <td>{at(n.voided_at)}</td>
                  <td className="strong">Cancelled<span className="sub">{n.void_reason}</span></td>
                  {many && <td />}
                  <td>{n.voided_by}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {n.spends.length === 0 && <p className="muted" style={{ padding: "0 18px 14px", margin: 0 }}>Nothing of it has been spent.</p>}
      </Card>
      {d.may && live && (
        <Card title="Change it">
          <div className="setting">
            <div>
              <strong>Last day</strong>
              <small>The note can be spent on this day, and not after. Empty: it does not end. {n.expired ? "It has expired: a later day opens it again." : ""}</small>
            </div>
            <form action={saveEnd} className="inline">
              <input type="hidden" name="id" value={n.id} />
              <input type="date" name="valid_to" min={today} defaultValue={n.valid_to ?? ""} aria-label="Last day" />
              <Submit className="btn-quiet btn-sm">Save</Submit>
            </form>
          </div>
          <div className="setting">
            <div>
              <strong>Cancel the note</strong>
              <small>A lost slip, or one given by mistake. What is left on it can no longer be spent, and this cannot be undone.</small>
            </div>
            <form action={voidNote} className="inline">
              <input type="hidden" name="id" value={n.id} />
              <input name="reason" placeholder="Why it is cancelled" aria-label="Why it is cancelled" required minLength={3} />
              <Submit className="btn-quiet btn-sm">Cancel the note</Submit>
            </form>
          </div>
        </Card>
      )}
    </div>
  );
}
