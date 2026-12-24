"use client";

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { parseRs } from "@/lib/money";
import { deliveryTotals, parseUnits } from "@/lib/orders";
import { fold } from "../../table-kit";

// A line of stock that can be ordered, with what each branch holds of it (thousandths, by the branch's place in the
// list of branches; one that holds none is left out). `cost` is cents.
export type BulkOption = { key: string; item: string; variant: string | null; label: string; sku: string | null; barcode: string | null; cost: number; mine: boolean; at: Record<string, number> };
// A line as it was saved: how many each branch gets, by its place too.
export type BulkStart = { key: string; item: string; variant: string | null; label: string; cost: number; at: Record<string, number> };
type Typed = { key: string; item: string; variant: string | null; label: string; cost: string; at: Record<string, string> };

const rs = (cents: number) => "Rs " + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shown = (q: number) => (q / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 });
const plain = (q: number) => String(q / 1000);

// The products of an order for all branches. A line says the total; open, it says how many each branch gets, beside
// what that branch holds. All of it travels with the form as one field, `lines`, in thousandths and cents; `lines_ok`
// is empty while something typed is not a number, and the server refuses the save then.
export function BulkEditor({ branches, options, start }: { branches: { id: string; name: string }[]; options: BulkOption[]; start: BulkStart[] }) {
  const [lines, setLines] = useState<Typed[]>(() =>
    start.map((l) => ({ ...l, cost: (l.cost / 100).toFixed(2), at: Object.fromEntries(Object.entries(l.at).map(([n, q]) => [n, plain(q)])) })),
  );
  // the line whose branches are being typed: one at a time, or twenty branches bury the list
  const [open, setOpen] = useState<string | null>(null);
  const [same, setSame] = useState("");
  const [q, setQ] = useState("");
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options]);
  const hay = useMemo(() => options.map((o) => ({ o, text: fold([o.label, o.sku ?? "", o.barcode ?? ""].join(" ")) })), [options]);
  const on = new Set(lines.map((l) => l.key));
  const words = fold(q).split(/\s+/).filter(Boolean);
  const code = q.trim().toLowerCase();
  const exact = code ? options.find((o) => (o.barcode ?? "").toLowerCase() === code || (o.sku ?? "").toLowerCase() === code) : undefined;
  // the supplier's own products first; what is on the order already is left out
  const offered = (words.length === 0 ? [] : hay.filter((h) => words.every((w) => h.text.includes(w))).map((h) => h.o))
    .filter((o) => !on.has(o.key))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.label.localeCompare(b.label))
    .slice(0, 8);

  const show = (key: string | null) => {
    setOpen(key);
    setSame("");
  };
  const add = (o: BulkOption) => {
    if (!on.has(o.key)) setLines((was) => [...was, { key: o.key, item: o.item, variant: o.variant, label: o.label, cost: (o.cost / 100).toFixed(2), at: {} }]);
    setQ("");
    show(o.key);
  };
  const change = (key: string, fn: (l: Typed) => Typed) => setLines((was) => was.map((l) => (l.key === key ? fn(l) : l)));

  const parsed = lines.map((l) => {
    const at = branches.map((_, i) => parseUnits(l.at[i] ?? ""));
    return { l, at, cost: parseRs(l.cost), qty: at.reduce<number>((a, x) => a + (x ?? 0), 0), wrong: at.some((x) => x === null) };
  });
  const bad = parsed.some((p) => p.wrong || p.cost === null);
  const empty = parsed.filter((p) => !p.wrong && p.qty === 0).length;
  const totals = deliveryTotals(parsed.map((p) => ({ qty: p.qty, unitCost: p.cost ?? 0 })));
  const sent = parsed.map((p) => ({
    item_id: p.l.item, variant_id: p.l.variant, unit_cost: p.cost,
    at: Object.fromEntries(branches.map((b, i) => [b.id, p.at[i] ?? 0] as const).filter(([, n]) => n > 0)),
  }));

  return (
    <div>
      <input type="hidden" name="lines" value={JSON.stringify(sent)} />
      <input type="hidden" name="lines_ok" value={bad ? "" : "1"} />
      <div className="card-body" style={{ paddingBottom: 0 }}>
        <label className="field" style={{ marginBottom: 8 }}>
          Add a product
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // Enter is the scanner's last key: it adds the product and never sends the form
              e.preventDefault();
              const pick = exact ?? (offered.length === 1 ? offered[0] : undefined);
              if (pick) add(pick);
            }}
            placeholder="Name, SKU or scan a barcode"
            autoComplete="off"
          />
        </label>
        {words.length > 0 && (
          <div className="bo-toolbar" style={{ marginBottom: 12 }}>
            {offered.map((o) => (
              <button key={o.key} type="button" className="btn-quiet btn-sm" onClick={() => add(o)}>
                {o.label}
              </button>
            ))}
            {offered.length === 0 && <span className="muted">{exact && on.has(exact.key) ? "Already on the order: Enter opens it." : "Nothing counted in stock is called that."}</span>}
          </div>
        )}
      </div>
      {lines.length === 0 ? (
        <div className="card-body muted">No products yet. Find the first one above, or add what every branch is low on.</div>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr><th>Product</th><th className="num">For all branches</th><th className="num">Unit cost (Rs)</th><th className="num">Line total</th><th /></tr>
            </thead>
            <tbody>
              {parsed.map(({ l, at, cost, qty, wrong }) => {
                const count = at.filter((x) => (x ?? 0) > 0).length;
                const held = byKey.get(l.key)?.at ?? {};
                return [
                  <tr key={l.key}>
                    <td className="strong">
                      {l.label}
                      <span className="sub muted">{wrong ? "A quantity is not a number" : count === 0 ? "No branch gets any yet" : count === 1 ? "for 1 branch" : `for ${count} branches`}</span>
                    </td>
                    <td className="num">
                      <button type="button" className="btn-quiet btn-sm" aria-expanded={open === l.key} onClick={() => show(open === l.key ? null : l.key)} aria-label={`${shown(qty)} of ${l.label}: how many each branch gets`} style={wrong ? { borderColor: "var(--red)" } : undefined}>
                        {shown(qty)}
                      </button>
                    </td>
                    <td className="num">
                      <input value={l.cost} onChange={(e) => change(l.key, (x) => ({ ...x, cost: e.target.value }))} inputMode="decimal" className="narrow" aria-label={`Unit cost of ${l.label}`} aria-invalid={cost === null} />
                    </td>
                    <td className="num">{cost !== null ? rs(Math.round((qty * cost) / 1000)) : <span className="muted">Not a number</span>}</td>
                    <td>
                      <button type="button" className="btn-link danger" onClick={() => setLines((was) => was.filter((x) => x.key !== l.key))} aria-label={`Remove ${l.label}`}>
                        <X aria-hidden="true" />
                      </button>
                    </td>
                  </tr>,
                  open === l.key && (
                    <tr key={l.key + "-at"}>
                      <td colSpan={5}>
                        <ul className="per-branch type">
                          {branches.map((b, i) => (
                            <li key={b.id}>
                              <label htmlFor={`at-${i}`}>
                                {b.name}
                                <span className="sub muted">has {shown(held[i] ?? 0)}</span>
                              </label>
                              <input id={`at-${i}`} className="narrow" inputMode="decimal" value={l.at[i] ?? ""} placeholder="0" onChange={(e) => change(l.key, (x) => ({ ...x, at: { ...x.at, [i]: e.target.value } }))} aria-invalid={at[i] === null} />
                            </li>
                          ))}
                        </ul>
                        <div className="bo-toolbar" style={{ margin: "0 0 6px" }}>
                          <input className="narrow" inputMode="decimal" value={same} onChange={(e) => setSame(e.target.value)} aria-label="The same for every branch" placeholder="0" />
                          <button type="button" className="btn-quiet btn-sm" disabled={parseUnits(same) === null || same.trim() === ""} onClick={() => change(l.key, (x) => ({ ...x, at: Object.fromEntries(branches.map((_, i) => [i, same.trim()])) }))}>
                            Give every branch this many
                          </button>
                          <span className="spacer" />
                          <button type="button" className="btn-quiet btn-sm" onClick={() => show(null)}>Done</button>
                        </div>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
            <tfoot>
              <tr>
                <td className="strong">{lines.length === 1 ? "1 product" : `${lines.length} products`}</td>
                <td className="num strong">{shown(totals.units)}</td>
                <td />
                <td className="num strong">{rs(totals.total)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {bad && <p className="note warn" style={{ margin: "12px 20px" }}>A quantity or a cost is not a number. Correct the ones marked before you save.</p>}
      {!bad && empty > 0 && <p className="muted" style={{ margin: "12px 20px" }}>{empty === 1 ? "1 product has" : `${empty} products have`} no quantity at any branch. It is left off when the order is sent.</p>}
    </div>
  );
}
