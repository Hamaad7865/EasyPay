"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronRight, Receipt } from "lucide-react";
import { DocPeek, PaperPrefetch } from "../../stock-movements/doc-peek";

// The journal's Payments, as Carfectionist has it: a line for each way the money came in, closed, with an arrow
// that opens it to the sales behind it, then the total. Each sale is a row of its own: its number (and, on a sale
// made on another day, "billed 20 Oct"), the customer, the items (the first and how many more; a sale with several
// opens to a row each), and a Receipt button that peeks the paper beside it and, clicked, opens it over the journal.
// Under the total, only when there is some: money paid on earlier sales and what is still on account (a line apart,
// a rule above it when it is not in the total). The page works out the figures and hands them over written.

const PEEK = "/backoffice/reports/journal/peek";

export type Sale = {
  id: string;
  kind: "receipt" | "invoice" | "deposit";
  number: string;
  // where the number leads (the Receipts search, the invoice page); none for a deposit
  href: string | null;
  // where the Receipt button leads when pressed: the pop-up over the journal for a receipt, the invoice page for an invoice
  open: string | null;
  customer: string | null;
  // "20 Oct" on a sale made on another day than the days of the report
  billed: string | null;
  // what a deposit says in place of a paper ("open", "collected")
  status?: string;
  items: { name: string; qty: string }[];
  amount: string;
};
export type Line = {
  label: string;
  // how many sales the line holds; `sales` may be fewer (the page shows the first 200)
  count?: number;
  n?: number;
  amount: string;
  note?: string;
  tone?: "muted" | "owed";
  // a rule above it: it sits below the total and is not in that figure
  divider?: boolean;
  before?: { amount: string; change: string };
  sales: Sale[];
};

export function Payments({
  methods, total, after, compared, first = "Payment method", showTotal = true, empty = "No money was taken in these days.",
}: { methods: Line[]; total: Line; after: Line[]; compared: boolean; first?: string; showTotal?: boolean; empty?: string }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [items, setItems] = useState<Set<string>>(() => new Set());
  const flip = (set: typeof setOpen, key: string) =>
    set((was) => {
      const next = new Set(was);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const cols = 6 + (compared ? 1 : 0);
  const before = (l: Line) => (compared ? <td className="num muted">{l.before?.amount} <span className="sub">{l.before?.change}</span></td> : null);

  const saleRows = (l: Line, on: boolean) => (
    <>
      <tr className="sale subhead" hidden={!on}>
        <td>Sale</td><td>Customer</td><td>Items</td><td>Receipt</td><td /><td className="num">Amount</td>{compared && <td />}
      </tr>
      {l.sales.map((s) => {
        const many = s.items.length > 1;
        const key = l.label + ":" + s.id;
        const sub = items.has(key);
        const [one] = s.items;
        return (
          <Fragment key={s.id}>
            <tr className="sale" hidden={!on}>
              <td>
                <span className="lead">
                  {many ? (
                    <button type="button" className={"chev" + (sub ? " on" : "")} aria-expanded={sub} aria-label={(sub ? "Hide the items of " : "Show the items of ") + s.number} onClick={() => flip(setItems, key)}>
                      <ChevronRight aria-hidden="true" />
                    </button>
                  ) : (
                    <span className="chev" />
                  )}
                  <span>
                    {s.href ? <Link href={s.href}>{s.number}</Link> : s.number}
                    {s.billed && <span className="billed" title={`Billed ${s.billed}`}>billed {s.billed}</span>}
                  </span>
                </span>
              </td>
              <td className={s.customer ? undefined : "muted"}>{s.customer ?? "Walk-in customer"}</td>
              <td className="muted">
                {!one ? (
                  "—"
                ) : many ? (
                  <>{sub ? `${s.items.length} items` : <>{one.name}{one.qty !== "1" && ` ×${one.qty}`} <span className="sub">+{s.items.length - 1} more</span></>}</>
                ) : (
                  <>{one.name}{one.qty !== "1" && ` ×${one.qty}`}</>
                )}
              </td>
              <td>
                {s.kind === "deposit" ? (
                  <span className="muted">{s.status}</span>
                ) : (
                  <DocPeek kind={s.kind} id={s.id} href={s.open} src={PEEK} label={s.number} className="btn-quiet btn-sm peek-btn" scroll={false}>
                    <Receipt aria-hidden="true" /> {s.kind === "invoice" ? "Invoice" : "Receipt"}
                  </DocPeek>
                )}
              </td>
              <td />
              <td className="num">{s.amount}</td>
              {compared && <td />}
            </tr>
            {many && s.items.map((it, i) => (
              <tr key={i} className="sale item" hidden={!on || !sub}>
                <td /><td />
                <td className="muted">· {it.name}{it.qty !== "1" && <span className="sub"> ×{it.qty}</span>}</td>
                <td /><td /><td />{compared && <td />}
              </tr>
            ))}
          </Fragment>
        );
      })}
    </>
  );

  const line = (l: Line) => {
    const opens = l.sales.length > 0;
    const on = open.has(l.label);
    const count = l.count ?? l.sales.length;
    return (
      <Fragment key={l.label}>
        <tr className={[opens ? "row" : "", on ? "on" : "", l.tone ?? "", l.divider ? "rule" : ""].filter(Boolean).join(" ") || undefined} onClick={opens ? () => flip(setOpen, l.label) : undefined}>
          <td className="lbl">
            <span className="lead">
              {opens ? (
                <button type="button" className="chev" aria-expanded={on} aria-label={(on ? "Close " : "Open ") + l.label} onClick={(e) => { e.stopPropagation(); flip(setOpen, l.label); }}>
                  <ChevronRight aria-hidden="true" />
                </button>
              ) : (
                <span className="chev" />
              )}
              <span className="name">{l.label}</span>
              {opens && <span className="count">({count} {count === 1 ? "sale" : "sales"})</span>}
            </span>
            {l.note && <span className="pay-note">{l.note}</span>}
          </td>
          <td /><td /><td />
          <td className="num">{l.n ?? ""}</td>
          <td className="num amount">{l.amount}</td>
          {before(l)}
        </tr>
        {/* written while closed too, hidden, so a line opens at once */}
        {opens && saleRows(l, on)}
      </Fragment>
    );
  };

  // the first papers, top of the page first, are fetched as the page settles
  const docs = [...methods, ...after].flatMap((l) => l.sales).filter((s) => s.kind !== "deposit").map((s) => ({ kind: s.kind, id: s.id }));
  return (
    <div className="j-scroll">
      <PaperPrefetch docs={docs} src={PEEK} />
      <table className="pay-open j-pay">
        <thead>
          <tr><th>{first}</th><th /><th /><th /><th className="num">Quantity</th><th className="num">Amount</th>{compared && <th className="num">Before</th>}</tr>
        </thead>
        <tbody>
          {methods.length === 0 && <tr><td colSpan={cols} className="muted">{empty}</td></tr>}
          {methods.map(line)}
        </tbody>
        <tbody>
          {showTotal && (
            <tr className="total">
              <td className="lbl">{total.label}</td>
              <td /><td /><td />
              <td />
              <td className="num">{total.amount}</td>
              {before(total)}
            </tr>
          )}
          {after.map(line)}
        </tbody>
      </table>
    </div>
  );
}
