"use client";

import { useMemo, useState } from "react";
import { Minus, Plus, SlidersHorizontal } from "lucide-react";
import { ADJUST_CHIPS, REASON_MAX, type Direction, units } from "@/lib/stock";
import { fold } from "../table-kit";
import { Submit } from "../busy";

// A line of stock a hand adjustment can be made on: a counted product, or one variant of it. `qty` is what the
// branch the page is working on holds now (thousandths), null when the page is looking at all branches of several.
export type AdjustOption = { key: string; item: string; variant: string | null; label: string; sku: string | null; barcode: string | null; qty: number | null };

const typed = (s: string): number | null => {
  const m = /^(\d{1,7})(?:[.,](\d{1,3}))?$/.exec(s.trim());
  const n = m ? Number(m[1]) * 1000 + Number((m[2] ?? "").padEnd(3, "0")) : 0;
  return n > 0 ? n : null;
};

// Stock put in or taken out by hand, after Carfectionist's Manual stock adjustment (2026-12-06): find the product,
// pick the branch, + or −, how many, and why. The reason is required: it is the only thing that says what
// happened, and it is kept with the movement. The chips fill it. The rules are the server's (adjust.ts); this
// form only keeps from sending what they would refuse.
export function AdjustForm({
  options, branches, working, action, back,
}: {
  options: AdjustOption[];
  branches: { id: string; name: string }[];
  // the branch the page is working on, or null for all of several (then the form asks which)
  working: string | null;
  action: (f: FormData) => Promise<void>;
  back: string;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<AdjustOption | null>(null);
  const [dir, setDir] = useState<Direction>("in");
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [code, setCode] = useState("adjust");
  const [store, setStore] = useState(working ?? "");

  const hay = useMemo(() => options.map((o) => ({ o, text: fold([o.label, o.sku ?? "", o.barcode ?? ""].join(" ")) })), [options]);
  const words = fold(q).split(/\s+/).filter(Boolean);
  const code1 = q.trim().toLowerCase();
  const exact = code1 ? options.find((o) => (o.barcode ?? "").toLowerCase() === code1 || (o.sku ?? "").toLowerCase() === code1) : undefined;
  const offered = words.length === 0 ? [] : hay.filter((h) => words.every((w) => h.text.includes(w))).map((h) => h.o).slice(0, 8);

  const n = typed(qty);
  const chips = ADJUST_CHIPS.filter((c) => c.dir === dir);
  const after = picked && picked.qty !== null && n !== null ? picked.qty + (dir === "in" ? n : -n) : null;
  const ready = picked !== null && n !== null && note.trim() !== "" && store !== "";

  const pick = (o: AdjustOption) => {
    setPicked(o);
    setQ("");
  };
  // a reason that goes the other way is not carried over: the note stays, the reason is an adjustment again
  const turn = (d: Direction) => {
    setDir(d);
    if (!ADJUST_CHIPS.some((c) => c.dir === d && c.reason === code)) setCode("adjust");
  };

  return (
    <form action={action} className="adj">
      <input type="hidden" name="back" value={back} />
      <input type="hidden" name="item" value={picked?.item ?? ""} />
      <input type="hidden" name="variant" value={picked?.variant ?? ""} />
      <input type="hidden" name="store" value={store} />
      <input type="hidden" name="dir" value={dir} />
      <input type="hidden" name="reason" value={code} />
      <div className="adj-title">
        <SlidersHorizontal aria-hidden="true" />
        Manual stock adjustment
      </div>
      <div className="adj-grid">
        <div className="adj-product">
          <label htmlFor="adj-q">Product</label>
          {picked ? (
            <div className="adj-picked">
              <span className="strong">{picked.label}</span>
              {picked.qty !== null && <span className="muted"> · {units(picked.qty)} on hand</span>}
              <button type="button" className="btn-link" onClick={() => setPicked(null)}>
                Change
              </button>
            </div>
          ) : (
            <>
              <input
                id="adj-q"
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  // Enter is a scanner's last key: it picks the product and never sends the form
                  e.preventDefault();
                  const one = exact ?? (offered.length === 1 ? offered[0] : undefined);
                  if (one) pick(one);
                }}
                placeholder="Name, SKU or scan a barcode"
                autoComplete="off"
              />
              {words.length > 0 && (
                <div className="adj-found">
                  {offered.map((o) => (
                    <button key={o.key} type="button" onClick={() => pick(o)}>
                      {o.label}
                      {o.qty !== null && <span className="muted"> · {units(o.qty)}</span>}
                    </button>
                  ))}
                  {offered.length === 0 && <span className="muted">Nothing counted in stock is called that.</span>}
                </div>
              )}
            </>
          )}
        </div>
        <div>
          <label htmlFor="adj-store">Location</label>
          {working || branches.length === 1 ? (
            <div className="adj-fixed">{branches.find((b) => b.id === (working ?? branches[0].id))?.name}</div>
          ) : (
            <select id="adj-store" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Branch">
              <option value="">Pick a branch</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div>
          <label>Direction</label>
          <div className="adj-dir" role="group" aria-label="Direction">
            <button type="button" className={dir === "in" ? "on in" : ""} aria-pressed={dir === "in"} onClick={() => turn("in")} aria-label="Put stock in">
              <Plus aria-hidden="true" />
            </button>
            <button type="button" className={dir === "out" ? "on out" : ""} aria-pressed={dir === "out"} onClick={() => turn("out")} aria-label="Take stock out">
              <Minus aria-hidden="true" />
            </button>
          </div>
        </div>
        <div>
          <label htmlFor="adj-qty">Qty</label>
          <input id="adj-qty" name="qty" value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" placeholder="0" className="adj-qty" autoComplete="off" />
        </div>
        <div className="adj-why">
          <label htmlFor="adj-note">Reason / note *</label>
          <input id="adj-note" name="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={REASON_MAX} placeholder="e.g. stock count correction" autoComplete="off" />
          <div className="adj-chips">
            {chips.map((c) => (
              <button
                key={c.label + c.dir}
                type="button"
                className={code === c.reason && note === c.label ? "on" : ""}
                onClick={() => {
                  setNote(c.label);
                  setCode(c.reason);
                }}
              >
                {c.label}
              </button>
            ))}
          </div>
          <p className="muted adj-hint">
            Required: it is kept with the movement below. A delivery with a cost is received under <a href="/backoffice/purchase-orders">Purchase orders</a>.
          </p>
        </div>
        <div className="adj-go">
          {after !== null && (
            <span className={after < 0 ? "adj-after neg" : "adj-after"}>
              {units(picked!.qty!)} → {units(after)}
            </span>
          )}
          <Submit className="btn" disabled={!ready}>
            Record
          </Submit>
        </div>
      </div>
    </form>
  );
}
