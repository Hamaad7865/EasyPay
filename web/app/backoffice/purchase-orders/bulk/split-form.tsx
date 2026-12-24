"use client";

import { useState } from "react";
import { parseUnits } from "@/lib/orders";
import { Submit } from "../../busy";

// A product that arrived for all the branches: what the branch it came to holds of it now, and for each other branch
// what it was ordered, what already left for it, and what is proposed now (lib/bulk.ts, splitNow).
export type SplitLine = { key: string; item: string; variant: string | null; label: string; held: number; got: number; ordered: number; at: { store: string; name: string; asked: number; sent: number; now: number }[] };

const shown = (q: number) => (q / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 });

// What arrived, shared out: one transfer to each branch that gets something. `seen` is how many there were already,
// so that two people doing this at once do not send it all twice.
export function SplitForm({ id, seen, from, lines, action }: { id: string; seen: number; from: string; lines: SplitLine[]; action: (f: FormData) => Promise<void> }) {
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.flatMap((l) => l.at.map((a) => [l.key + "/" + a.store, a.now > 0 ? String(a.now / 1000) : ""]))),
  );
  const parsed = lines.map((l) => {
    const at = l.at.map((a) => ({ a, qty: parseUnits(typed[l.key + "/" + a.store] ?? "") }));
    const out = at.reduce((n, x) => n + (x.qty ?? 0), 0);
    return { l, at, out, over: out > Math.max(0, l.held) };
  });
  const bad = parsed.some((p) => p.over || p.at.some((x) => x.qty === null));
  const goes = parsed.flatMap((p) => p.at.filter((x) => (x.qty ?? 0) > 0).map((x) => ({ store: x.a.store, item: p.l.item, variant: p.l.variant, qty: x.qty })));
  const count = new Set(goes.map((g) => g.store)).size;
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="seen" value={seen} />
      <input type="hidden" name="lines" value={JSON.stringify(goes)} />
      <input type="hidden" name="lines_ok" value={bad ? "" : "1"} />
      {parsed.map(({ l, at, out, over }) => (
        <div className="card-body" key={l.key} style={{ paddingBottom: 0 }}>
          <p style={{ margin: "0 0 8px" }}>
            <strong>{l.label}</strong>{" "}
            <span className="muted">
              {shown(l.got)} of {shown(l.ordered)} arrived, {shown(l.held)} at {from} now.
            </span>{" "}
            <span className={over ? undefined : "muted"} style={over ? { color: "var(--red)" } : undefined}>{over ? `${shown(out)} is more than there is.` : `Sending ${shown(out)}.`}</span>
          </p>
          <ul className="per-branch type">
            {at.map(({ a, qty }) => (
              <li key={a.store}>
                <label htmlFor={`s-${l.key}-${a.store}`}>
                  {a.name}
                  <span className="sub muted">ordered {shown(a.asked)}{a.sent > 0 ? `, ${shown(a.sent)} sent` : ""}</span>
                </label>
                <input id={`s-${l.key}-${a.store}`} className="narrow" inputMode="decimal" placeholder="0" value={typed[l.key + "/" + a.store] ?? ""} onChange={(e) => setTyped((was) => ({ ...was, [l.key + "/" + a.store]: e.target.value }))} aria-invalid={qty === null || over} />
              </li>
            ))}
          </ul>
        </div>
      ))}
      <div className="card-foot">
        <span className="muted">{count === 0 ? "Nothing to send." : `Makes ${count === 1 ? "1 transfer" : `${count} transfers`}. Each branch receives its own.`}</span>
        <Submit disabled={bad || count === 0}>Send to the branches</Submit>
      </div>
    </form>
  );
}
