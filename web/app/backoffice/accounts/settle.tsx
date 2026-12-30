"use client";

import { useState } from "react";
import { Banknote } from "lucide-react";
import { parseRs } from "@/lib/money";
import { tickOf } from "@/lib/settle-split";
import { Drawer } from "../drawer";
import { Submit } from "../busy";
import { settle } from "./actions";

export type SettleDoc = { kind: "bill" | "invoice"; id: string; number: string; owed: number; says: string; overdue: boolean };

// Settle account (after Carfectionist's panel): tick what the customer is paying, say how, and it is put on those
// bills, the oldest first. The amount follows the ticks until it is typed.
export function SettlePanel({ customer, name, from, payment, docs, types, decimals, quiet }: {
  customer: string; name: string; from: "customer" | "account";
  payment: string; // made with the page: the same form sent twice is one payment
  docs: SettleDoc[]; types: { id: string; name: string }[]; decimals: number; quiet?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false); // the button is in the panel's foot, outside the form: it is told
  const [on, setOn] = useState<Set<string>>(new Set(docs.map((d) => d.id)));
  const [typed, setTyped] = useState<string | null>(null);
  const rs = (cents: number) => "Rs " + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const picked = docs.filter((d) => on.has(d.id));
  const total = picked.reduce((a, d) => a + d.owed, 0);
  const plain = (total / 100).toFixed(total % 100 === 0 ? decimals : 2);
  const amount = typed ?? plain;
  const cents = parseRs(amount);
  const wrong = picked.length === 0 ? "Tick at least one bill." : cents === null || cents <= 0 ? "Type the amount received." : cents > total ? `That is more than the ${rs(total)} you ticked.` : null;
  const flip = (id: string) => {
    const next = new Set(on);
    if (!next.delete(id)) next.add(id);
    setOn(next);
    setTyped(null);
  };
  const start = () => {
    setOn(new Set(docs.map((d) => d.id)));
    setTyped(null);
    setOpen(true);
  };
  return (
    <>
      <button type="button" className={quiet ? "btn-quiet" : undefined} onClick={start}>
        <Banknote aria-hidden="true" />
        Settle account
      </button>
      <Drawer
        open={open}
        title="Settle account"
        subtitle={`Money received from ${name} outside a till: a transfer, a cheque, or cash handed to you.`}
        onClose={() => setOpen(false)}
        foot={(close) => (
          <>
            <Submit form="settle-form" busy={busy} disabled={wrong !== null}>{wrong || cents === null ? "Settle" : `Settle ${rs(cents)}`}</Submit>
            <button type="button" className="btn-quiet" onClick={close}>Cancel</button>
          </>
        )}
      >
        <form
          id="settle-form"
          action={async (f) => {
            try {
              await settle(f);
            } finally {
              setBusy(false);
            }
          }}
          onSubmit={(e) => {
            if (wrong || !window.confirm(`Record ${rs(cents!)} received from ${name}? It cannot be undone here.`)) return e.preventDefault();
            setBusy(true);
          }}
        >
          <input type="hidden" name="customer" value={customer} />
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="payment" value={payment} />
          <div className="settle-list">
            <label className="settle-row settle-all">
              <input type="checkbox" checked={picked.length === docs.length} onChange={() => { setOn(picked.length === docs.length ? new Set() : new Set(docs.map((d) => d.id))); setTyped(null); }} />
              <span>Select all</span>
              <strong>{rs(docs.reduce((a, d) => a + d.owed, 0))}</strong>
            </label>
            {docs.map((d) => (
              <label key={d.id} className="settle-row">
                <input type="checkbox" name="doc" value={tickOf(d)} checked={on.has(d.id)} onChange={() => flip(d.id)} />
                <span>
                  {d.number}
                  <span className={d.overdue ? "sub neg" : "sub"}>{d.says}</span>
                </span>
                <strong>{rs(d.owed)}</strong>
              </label>
            ))}
          </div>
          <label className="field">
            Amount received, in rupees
            <input name="amount" value={amount} onChange={(e) => setTyped(e.target.value)} inputMode="decimal" required data-focus />
            <small className={wrong ? "neg" : "muted"}>{wrong ?? (cents! < total ? `The oldest are paid first; ${rs(total - cents!)} stays owed.` : "Pays off everything ticked.")}</small>
          </label>
          <label className="field">
            How it was paid
            <select name="type" required defaultValue={types[0]?.id}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="field">
            Reference
            <input name="reference" maxLength={120} placeholder="Bank reference, cheque number…" />
          </label>
          <p className="muted">It is dated today, shows in the Sales journal, and is in no till&apos;s drawer or day closing. Cash put in a till is taken on the till instead.</p>
        </form>
      </Drawer>
    </>
  );
}
