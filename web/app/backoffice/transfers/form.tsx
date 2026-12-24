"use client";

import { useMemo, useState } from "react";
import { X } from "lucide-react";
import { parseUnits } from "@/lib/orders";
import { fold } from "../table-kit";
import { Submit } from "../busy";

// A line of stock that can be sent: a counted product, or one variant of it, with what each branch holds of it
// (thousandths, by the branch's place in the list of branches; a branch that holds none is left out: an account can
// have twenty branches and thousands of lines).
export type SendOption = { key: string; item: string; variant: string | null; label: string; sku: string | null; barcode: string | null; at: Record<string, number> };
type Typed = { key: string; qty: string };

const shown = (q: number) => (q / 1000).toLocaleString("en-US", { maximumFractionDigits: 3 });

// A transfer as it is being made (multi-branch, the spec's section 7): From, To, and the lines, found by name, SKU
// or a scanned barcode. What each line holds at From is said beside it. The lines travel with the form as one
// field, `lines`, in thousandths; `lines_ok` is empty while a quantity is not a number, and the server refuses then.
//
// `mode`: "send" moves stock out of From; "ask" asks From for it and moves nothing (0161), so more than From holds may
// be asked, and each line says which branches have it. `mine` are the branches this login works at: the ones it sends
// from, or asks for.
export function TransferForm({
  action, branches, mine, from: startFrom, to: startTo, options, mode = "send", lines: startLines = [], request = null, note = "",
}: {
  action: (f: FormData) => Promise<void>;
  branches: { id: string; name: string }[];
  mine: string[];
  from: string;
  to?: string;
  options: SendOption[];
  mode?: "send" | "ask";
  lines?: { key: string; qty: number }[];
  // the request this transfer answers: its two branches are its own
  request?: string | null;
  note?: string;
}) {
  const ask = mode === "ask";
  const [from, setFrom] = useState(startFrom);
  const [to, setTo] = useState(startTo ?? branches.find((b) => b.id !== startFrom)?.id ?? "");
  const [how, setHow] = useState(branches.length > 2 ? "way" : "there");
  const [lines, setLines] = useState<Typed[]>(() => startLines.map((l) => ({ key: l.key, qty: shown(l.qty).replaceAll(",", "") })));
  const place = useMemo(() => new Map(branches.map((b, i) => [b.id, String(i)])), [branches]);
  const heldAt = (o: SendOption, id: string) => o.at[place.get(id) ?? ""] ?? 0;
  const fromList = ask ? branches : branches.filter((b) => mine.includes(b.id));
  const toList = ask ? branches.filter((b) => mine.includes(b.id)) : branches;
  // only someone who works at both ends can say that it has arrived
  const both = !ask && mine.includes(to);
  const onWay = !both || how === "way";
  const [q, setQ] = useState("");
  const byKey = useMemo(() => new Map(options.map((o) => [o.key, o])), [options]);
  const hay = useMemo(() => options.map((o) => ({ o, text: fold([o.label, o.sku ?? "", o.barcode ?? ""].join(" ")) })), [options]);
  const on = new Set(lines.map((l) => l.key));
  const words = fold(q).split(/\s+/).filter(Boolean);
  const code = q.trim().toLowerCase();
  const exact = code ? options.find((o) => (o.barcode ?? "").toLowerCase() === code || (o.sku ?? "").toLowerCase() === code) : undefined;
  // what From holds comes first; what is on the list already is left out
  const offered = (words.length === 0 ? [] : hay.filter((h) => words.every((w) => h.text.includes(w))).map((h) => h.o))
    .filter((o) => !on.has(o.key))
    .sort((a, b) => Number(heldAt(b, from) > 0) - Number(heldAt(a, from) > 0) || a.label.localeCompare(b.label))
    .slice(0, 8);
  const add = (o: SendOption) => {
    setLines((was) => (was.some((l) => l.key === o.key) ? was.map((l) => (l.key === o.key ? { ...l, qty: shown((parseUnits(l.qty) ?? 0) + 1000) } : l)) : [...was, { key: o.key, qty: "1" }]));
    setQ("");
  };
  const parsed = lines.filter((l) => byKey.has(l.key)).map((l) => ({ l, o: byKey.get(l.key)!, qty: parseUnits(l.qty) }));
  const bad = parsed.some((p) => p.qty === null || p.qty === 0);
  const name = (id: string) => branches.find((b) => b.id === id)?.name ?? "";
  // who has it, most first: for a branch that is asking
  const who = (o: SendOption) =>
    branches.map((b) => ({ name: b.name, q: heldAt(o, b.id), id: b.id })).filter((x) => x.q > 0 && x.id !== to).sort((a, b) => b.q - a.q);
  const sent = parsed.filter((p) => p.qty).map((p) => ({ item: p.o.item, variant: p.o.variant, qty: p.qty }));

  return (
    <form action={action}>
      <input type="hidden" name="lines" value={JSON.stringify(sent)} />
      <input type="hidden" name="lines_ok" value={bad ? "" : "1"} />
      {request && <input type="hidden" name="request" value={request} />}
      <div className="card">
        <div className="card-body">
          <div className="grid-3" style={{ gap: "0 20px" }}>
            <label className="field">
              {ask ? "Ask" : "From"}
              <select
                name="from"
                value={from}
                onChange={(e) => {
                  const v = e.target.value;
                  setFrom(v);
                  // To is never From: picking To's branch as From moves To to another one
                  if (to === v) setTo(toList.find((b) => b.id !== v)?.id ?? "");
                }}
                required
              >
                {(request ? fromList.filter((b) => b.id === from) : fromList).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label className="field">
              {ask ? "For" : "To"}
              <select name="to" value={to} onChange={(e) => setTo(e.target.value)} required>
                {toList.filter((b) => (request ? b.id === to : b.id !== from)).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            <label className="field">
              Note
              <input name="note" maxLength={200} defaultValue={note} placeholder={ask ? "For example, when you need it" : "For example, who takes it"} />
            </label>
            {both && (
              <label className="field">
                Has it arrived?
                <select name="how" value={how} onChange={(e) => setHow(e.target.value)}>
                  <option value="way">It is on its way, {name(to)} will receive it</option>
                  <option value="there">It is there already</option>
                </select>
              </label>
            )}
          </div>
        </div>
      </div>
      <div className="card flush">
        <div className="card-head">
          <div>
            <h2>{ask ? "What you need" : "What is sent"}</h2>
            <p>
              Find a product by its name, its SKU or by scanning it.{" "}
              {ask
                ? `Nothing moves yet: ${name(from) || "the other branch"} sends it, or says why not.`
                : onWay
                  ? `It leaves ${name(from)} now, and is ${name(to) || "the other branch"}'s once they receive it.`
                  : `It leaves ${name(from)} and arrives at ${name(to)} at once.`}
            </p>
          </div>
        </div>
        <div className="card-body" style={{ paddingBottom: 0 }}>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              const pick = exact ?? (offered.length === 1 ? offered[0] : undefined);
              if (pick) add(pick);
            }}
            placeholder="Name, SKU or scan a barcode"
            aria-label={ask ? "Find a product to ask for" : "Find a product to send"}
            style={{ width: "100%" }}
          />
          {offered.length > 0 && (
            <ul className="plain" style={{ margin: "6px 0 0" }}>
              {offered.map((o) => (
                <li key={o.key}>
                  <button type="button" className="btn-quiet btn-sm" onClick={() => add(o)}>
                    {o.label} · {shown(heldAt(o, from))} at {name(from)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <table>
          <thead>
            <tr><th>Product</th><th className="num">At {name(from)}</th><th className="num">{ask ? "To ask for" : "To send"}</th><th /></tr>
          </thead>
          <tbody>
            {parsed.length === 0 && (
              <tr><td colSpan={4} className="muted">Nothing yet: find the products above.</td></tr>
            )}
            {parsed.map((p) => {
              const held = heldAt(p.o, from);
              const over = !ask && p.qty !== null && p.qty > held;
              const has = ask ? who(p.o) : [];
              return (
                <tr key={p.l.key}>
                  <td className="strong">
                    {p.o.label}
                    {ask && (
                      <span className="sub muted">
                        {has.length === 0 ? "No branch has any" : has.slice(0, 4).map((x) => `${x.name} ${shown(x.q)}`).join(", ") + (has.length > 4 ? ` and ${has.length - 4} more` : "")}
                      </span>
                    )}
                  </td>
                  <td className="num">{shown(held)}</td>
                  <td className="num">
                    <input
                      className="narrow"
                      inputMode="decimal"
                      value={p.l.qty}
                      onChange={(e) => setLines((was) => was.map((x) => (x.key === p.l.key ? { ...x, qty: e.target.value } : x)))}
                      aria-label={`How many of ${p.o.label}`}
                      style={over || p.qty === null ? { borderColor: "var(--red)" } : undefined}
                    />
                    {over && <span className="sub neg">only {shown(held)} there</span>}
                  </td>
                  <td>
                    <button type="button" className="btn-quiet btn-sm" onClick={() => setLines((was) => was.filter((x) => x.key !== p.l.key))} aria-label={`Take ${p.o.label} off`}>
                      <X aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="bo-toolbar">
        <Submit disabled={parsed.length === 0 || bad || !to || !from}>{ask ? "Ask for it" : "Send"}</Submit>
        <span className="muted">
          {ask ? "You can take it back until it is answered." : onWay ? "Until it is received, you can call it back." : "Nothing is undone: a mistake is sent back with another transfer."}
        </span>
      </div>
    </form>
  );
}
