import type { OpenSale } from "@/lib/open-sales";
import type { Mode } from "@/lib/mode";
import { Submit } from "../../busy";
import { hideOpenSale, showOpenSale } from "./actions";

// What is not paid yet, above the receipts and whatever days are picked: an
// unpaid sale has no receipt, so nothing below would ever show it.
export function OpenSales({ rows, mode, m, at, many, may }: {
  rows: OpenSale[]; mode: Mode; m: (v: string) => string; at: (v: Date) => string; many: boolean; may: boolean;
}) {
  const shop = mode === "retail";
  const waiting = rows.filter((r) => !r.hidden);
  const off = rows.filter((r) => r.hidden);
  const what = (r: OpenSale) => [r.order_no, r.name, r.table_name].filter(Boolean).join(" · ") || (shop ? "Sale" : "Order");
  const items = (r: OpenSale) => (r.lines ?? []).map((l) => (l.qty === 1000 ? l.name : `${l.qty / 1000} × ${l.name}`)).join(", ");
  const table = (list: OpenSale[], hidden: boolean) => (
    <table>
      <thead>
        <tr>
          <th>{shop ? "Sale" : "Order"}</th>
          <th>Started</th>
          {many && <th>Branch</th>}
          <th>What is on it</th>
          <th className="num">To pay</th>
          {may && <th />}
        </tr>
      </thead>
      <tbody>
        {list.map((r) => (
          <tr key={r.id}>
            <td className="strong">{what(r)}</td>
            <td>{at(r.created_at)}{r.by && <span className="sub">{r.by}</span>}</td>
            {many && <td>{r.branch}</td>}
            <td>{items(r) || <span className="muted">Nothing left on it</span>}</td>
            <td className="num strong">{m(r.amount)}</td>
            {may && (
              <td>
                {hidden ? (
                  <form action={showOpenSale}>
                    <input type="hidden" name="id" value={r.id} />
                    <Submit className="btn-quiet btn-sm">Put it back</Submit>
                  </form>
                ) : (
                  <details>
                    <summary className="muted" style={{ cursor: "pointer", fontSize: 12.5 }}>Take off this list</summary>
                    <form action={hideOpenSale} style={{ marginTop: 6 }}>
                      <input type="hidden" name="id" value={r.id} />
                      <p className="muted" style={{ fontSize: 12.5 }}>Only if no till holds it. Nothing is deleted or paid: a till that still has it can take the money.</p>
                      <Submit className="btn-quiet btn-sm">Take it off</Submit>
                    </form>
                  </details>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
  if (rows.length === 0) return null;
  return (
    <section id="open" style={{ marginBottom: 22 }}>
      {waiting.length > 0 && (
        <>
          <h2>Not paid yet ({waiting.length})</h2>
          <p className="muted">
            {shop
              ? "Still open on a till, so no money is recorded. To finish one, open it under Parked on that till (or on its selling screen), then take payment or clear it. If no till has it any more, take it off this list."
              : "Still open on a till, so no money is recorded. To finish one, open it under Orders on that till, then take payment or void what is on it. If no till has it any more, take it off this list."}
          </p>
          {table(waiting, false)}
        </>
      )}
      {off.length > 0 && (
        <details>
          <summary className="muted" style={{ cursor: "pointer" }}>Taken off the list ({off.length})</summary>
          {table(off, true)}
        </details>
      )}
    </section>
  );
}
