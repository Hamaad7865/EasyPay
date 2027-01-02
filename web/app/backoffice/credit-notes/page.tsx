import Link from "next/link";
import { notFound } from "next/navigation";
import { Ticket } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { onMra } from "@/lib/mra";
import { readShared } from "@/lib/db";
import { loadSettings, money } from "@/lib/settings";
import { clock, fmtDay, lists } from "@/lib/report";
import { type Holder, SOON, whoHasCredit } from "@/lib/credit-notes";
import { matches } from "@/lib/owed";
import { Empty, Flash, one, PageHead, type Search } from "../ui";
import { Submit } from "../busy";
import { Glide } from "../eu/glide";
import { Stat } from "../reports/parts";
import { CsvButton } from "../reports/print-button";

// A shop's credit notes (migration 0109): what an exchange left over for the
// customer, printed as a slip at the till and spent there by its number.
// First by customer: how much each has to spend. Then the notes themselves:
// open, ending soon, and over. Nothing is issued from here: a note only comes
// out of an exchange or a cancelled deposit at a till. One opened shows where
// it was spent; its name, its last day and cancelling it are there.

const PATH = "/backoffice/credit-notes";

type Row = {
  id: string;
  number: string;
  // the branch that issued it
  branch: string;
  amount: string;
  balance: string;
  valid_to: string | null;
  status: "open" | "used" | "void";
  created_at: string;
  void_reason: string | null;
  used_at: string | null;
  refund_no: string | null;
  receipt_no: string | null;
  deposit_no: string | null;
  customer: string | null;
  customer_id: string | null;
  issued_by: string | null;
  spends: string;
  expired: boolean;
};

const SHOWS = [
  ["", "By customer"],
  ["open", "Open notes"],
  ["soon", "Ending soon"],
  ["closed", "Used, expired, cancelled"],
] as const;

export default async function CreditNotesPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  if (ctx.mode !== "retail") notFound();
  const show = SHOWS.find(([k]) => k === one(sp.show))?.[0] ?? "";
  const q = one(sp.q).trim().slice(0, 60);
  const d = await readShared(ctx, async (c) => {
    const l = await lists(c, ctx.tenantId);
    return {
    l,
    s: await loadSettings(c, ctx.tenantId),
    holders: await whoHasCredit(c, ctx.tenantId, l.tz),
    rows: show === "" ? [] : (
      await c.query(
        `select n.id, n.number, n.amount, n.balance, n.valid_to::text as valid_to, n.status, n.created_at, n.void_reason, n.used_at,
                r.number as refund_no, o.number as receipt_no, dp.number as deposit_no, cu.name as customer, n.customer_id, e.name as issued_by, st.name as branch,
                (n.status = 'open' and n.valid_to is not null and n.valid_to < (now() at time zone $4)::date) as expired,
                (select count(*) from receipt_payments rp
                   join receipts s on s.tenant_id = rp.tenant_id and s.id = rp.receipt_id and s.type = 'sale' and s.deleted_at is null
                   join payment_types pt on pt.tenant_id = rp.tenant_id and pt.id = rp.payment_type_id
                  where rp.tenant_id = n.tenant_id and rp.reference = n.number and pt.kind = 'credit_note') as spends
           from credit_notes n
           left join receipts r on r.tenant_id = n.tenant_id and r.id = n.refund_id
           left join receipts o on o.tenant_id = r.tenant_id and o.id = r.refund_of
           left join deposits dp on dp.tenant_id = n.tenant_id and dp.id = n.deposit_id
           left join customers cu on cu.tenant_id = n.tenant_id and cu.id = n.customer_id
           left join employees e on e.tenant_id = n.tenant_id and e.id = n.issued_by
           join stores st on st.tenant_id = n.tenant_id and st.id = n.store_id
          where n.tenant_id = $1 and n.deleted_at is null
            and (n.status = 'open' and (n.valid_to is null or n.valid_to >= (now() at time zone $4)::date)) = ($2 <> 'closed')
            and ($2 <> 'soon' or n.valid_to <= (now() at time zone $4)::date + $5::int)
            and ($3 = '' or n.number ilike '%' || $3 || '%' or cu.name ilike '%' || $3 || '%' or ($6 <> '' and regexp_replace(cu.phone, '\\D', '', 'g') like '%' || $6 || '%'))
          order by case when $2 = 'soon' then n.valid_to end, n.created_at desc limit 300`,
        [ctx.tenantId, show, q, l.tz, SOON, q.replace(/\D/g, "").length >= 3 ? q.replace(/\D/g, "") : ""],
      )
    ).rows as Row[],
    };
  });
  const at = clock(d.l.tz);
  const m = (v: string | number) => money(Number(v), d.s.decimals);
  const open = d.rows.reduce((a, r) => a + Number(r.balance), 0);
  const named = d.holders.filter((h) => h.customer_id);
  const nobody = d.holders.find((h) => !h.customer_id);
  const sum = (k: "credit" | "ending" | "notes") => d.holders.reduce((a, h) => a + h[k], 0);
  const found = named.filter((h) => matches(q, h.name, h.phone));
  const href = (k: string) => PATH + (k || q ? "?" + new URLSearchParams({ ...(k ? { show: k } : {}), ...(q ? { q } : {}) }) : "");
  // a note is spent at any branch: with several, each says which issued it (the spec's section 3)
  const many = d.l.stores.length > 1;
  const state = (r: Row) =>
    r.status === "void" ? `Cancelled: ${r.void_reason ?? ""}` : r.status === "used" ? `Used up${r.used_at ? " " + at(r.used_at) : ""}` : r.expired ? `Expired on ${fmtDay(r.valid_to!)}` : r.valid_to ? `Valid to ${fmtDay(r.valid_to)}` : "Does not expire";
  return (
    <div>
      {/* for a client on MRA a credit note is the MRA's word for a refund: EasyPay's are store credit (design 7, 0132) */}
      <PageHead
        title={onMra(ctx.mra) ? "Store credit" : "Credit notes"}
        lede={`What each customer has to spend: left over from an exchange or a cancelled deposit, printed as a slip at the till and spent there in one go or in parts. A note is issued only at a till; open one here to see where it went, or to change or cancel it.${onMra(ctx.mra) ? " It is store credit, not an MRA credit note: a refund goes to the MRA as one by itself." : ""}`}
      >
        <CsvButton />
        <Link href="/backoffice/settings" className="btn-quiet">Returns setting</Link>
      </PageHead>
      <Flash sp={sp} />
      <div className="stats">
        <Stat label="Credit to spend" value={m(sum("credit"))} note={`on ${sum("notes")} ${sum("notes") === 1 ? "note" : "notes"}`} />
        <Stat label="Customers with credit" value={String(named.length)} />
        <Stat label="On notes with no name" value={m(nobody?.credit ?? 0)} note={nobody ? `${nobody.notes} ${nobody.notes === 1 ? "note" : "notes"}` : "Every note names its customer"} />
        <Stat label={`Ends within ${SOON} days`} value={m(sum("ending"))} />
      </div>
      <form method="get" className="inline" style={{ margin: "16px 0 14px", flexWrap: "wrap" }}>
        {show && <input type="hidden" name="show" value={show} />}
        <input name="q" defaultValue={q} placeholder={show ? "Number, customer or phone" : "Customer or phone"} aria-label="Find credit" style={{ minWidth: 220 }} />
        <Submit className="btn-quiet btn-sm">Find</Submit>
        <Glide as="span" className="seg">
          {SHOWS.map(([k, label]) => <Link key={k} href={href(k)} className={show === k ? "on" : undefined}>{label}</Link>)}
        </Glide>
      </form>
      {show === "" ? (
        <ByCustomer found={found} nobody={q ? undefined : nobody} q={q} m={m} />
      ) : d.rows.length === 0 ? (
        <Empty icon={Ticket} title={q ? `Nothing here matches “${q}”` : show === "open" ? "No open credit notes" : show === "soon" ? `No note ends within ${SOON} days` : "Nothing here"}>
          {show === "open"
            ? "A note is issued at the till when an exchange is worth less than what came back, and Returns is set to keep the rest on a credit note."
            : show === "soon"
              ? "Open notes whose last day is near show here, so the customer can be told in time."
              : "Used, expired and cancelled notes show here."}
        </Empty>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Number</th>
              <th>Issued</th>
              {many && <th>Branch</th>}
              <th>From</th>
              <th>Customer</th>
              <th className="num">Amount</th>
              <th className="num">Left</th>
              <th>State</th>
              <th>Spent on</th>
            </tr>
          </thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.id}>
                <td className="strong"><Link href={`${PATH}/${r.id}`}>{r.number}</Link></td>
                <td>{at(r.created_at)}{r.issued_by && <span className="sub">{r.issued_by}</span>}</td>
                {many && <td>{r.branch}</td>}
                <td>
                  {r.deposit_no ? (
                    <>
                      <Link href={`/backoffice/deposits?q=${encodeURIComponent(r.deposit_no)}`}>{r.deposit_no}</Link>
                      <span className="sub">a cancelled deposit</span>
                    </>
                  ) : (
                    <>{r.refund_no}{r.receipt_no && <span className="sub">exchange of {r.receipt_no}</span>}</>
                  )}
                </td>
                <td>{r.customer ? <Link href={`/backoffice/customers/${r.customer_id}`}>{r.customer}</Link> : <span className="muted">Not named</span>}</td>
                <td className="num">{m(r.amount)}</td>
                <td className="num strong">{m(r.balance)}</td>
                <td>{state(r)}</td>
                <td>{Number(r.spends) === 0 ? <span className="muted">Nothing yet</span> : `${r.spends} ${Number(r.spends) === 1 ? "sale" : "sales"}`}</td>
              </tr>
            ))}
          </tbody>
          {show !== "closed" && (
            <tfoot>
              <tr>
                <td colSpan={many ? 5 : 4}>{d.rows.length} {d.rows.length === 1 ? "note" : "notes"}</td>
                <td className="num">{m(d.rows.reduce((a, r) => a + Number(r.amount), 0))}</td>
                <td className="num">{m(open)}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          )}
        </table>
      )}
    </div>
  );
}

// How much each customer has, the most first. Notes that name nobody are one line under them: whoever holds the slip can spend it.
function ByCustomer({ found, nobody, q, m }: { found: Holder[]; nobody?: Holder; q: string; m: (v: string | number) => string }) {
  if (found.length === 0 && !nobody)
    return (
      <Empty icon={Ticket} title={q ? `Nobody with credit matches “${q}”` : "Nobody has credit to spend"}>
        {q ? "To find a note by its number, look under Open notes." : "A note is issued at the till when an exchange is worth less than what came back, and Returns is set to keep the rest on a credit note."}
      </Empty>
    );
  return (
    <table>
      <thead>
        <tr>
          <th>Customer</th>
          <th className="num">Open notes</th>
          <th>First one ends</th>
          <th className="num">Ends within {SOON} days</th>
          <th className="num">Credit to spend</th>
        </tr>
      </thead>
      <tbody>
        {[...found, ...(nobody ? [nobody] : [])].map((h) => (
          <tr key={h.customer_id ?? "nobody"}>
            <td className="strong">
              {h.customer_id ? <Link href={`/backoffice/customers/${h.customer_id}`}>{h.name ?? "A customer"}</Link> : <Link href={`${PATH}?show=open`} className="muted">No name on the note</Link>}
              {(h.phone || h.removed) && <span className="sub">{[h.phone, h.removed ? "removed from Customers" : null].filter(Boolean).join(" · ")}</span>}
              {!h.customer_id && <span className="sub">open a note to put its customer&apos;s name on it</span>}
            </td>
            <td className="num">{h.notes}</td>
            <td>{h.ends ? fmtDay(h.ends) : <span className="muted">Does not end</span>}</td>
            <td className={h.ending > 0 ? "num neg" : "num"}>{h.ending > 0 ? m(h.ending) : ""}</td>
            <td className="num strong">{m(h.credit)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
