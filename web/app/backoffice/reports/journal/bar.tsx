"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, Printer, SlidersHorizontal } from "lucide-react";
import { RangePicker, type Preset } from "../../eu/range";

// The journal's bar, after Carfectionist's: Period (a choice of days) beside the days themselves, Compare with
// (each choice written with the days it means), and More filters in a pop-up with a badge for what narrows the
// report. Period and Compare act the moment they are chosen; More filters acts on Validate, so several filters
// change in one trip. The address is the report's only state: this only ever writes it.

type Params = { from: string; to: string; cmp: string; dev: string; usr: string; item: string; t0: string; t1: string };
export type Facets = { devices: string[]; users: string[]; items: string[] };
const FULL = { t0: "00:00", t1: "23:59" };

export function JournalBar({
  path, params, presets, today, compares, facets, itemWord, badge, pdfHref,
}: {
  path: string;
  params: Params;
  presets: (Preset & { key: string })[];
  today: string;
  // each way to compare, with the days it means ("Previous period · 1 Dec to 5 Dec 2026")
  compares: { key: string; label: string }[];
  facets: Facets;
  itemWord: string;
  badge: number;
  pdfHref: string;
}) {
  const router = useRouter();
  const go = (next: Partial<Params>) => {
    const merged: Record<string, string> = { ...params, ...next };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v && !(k === "cmp" && v === "none")) q.set(k, v);
    router.replace(`${path}?${q}`, { scroll: false });
  };
  const current = presets.find((p) => p.from === params.from && p.to === params.to)?.key ?? "custom";
  // the rest of the address the days keep, as a range pick writes it
  const keep = new URLSearchParams(Object.entries({ cmp: params.cmp === "none" ? "" : params.cmp, dev: params.dev, usr: params.usr, item: params.item, t0: params.t0, t1: params.t1 }).filter(([, v]) => v)).toString();

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState({ dev: params.dev, usr: params.usr, item: params.item, t0: params.t0, t1: params.t1 });
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  const show = () => {
    setDraft({ dev: params.dev, usr: params.usr, item: params.item, t0: params.t0, t1: params.t1 });
    setOpen(true);
  };
  const apply = (d: typeof draft) => {
    go({ dev: d.dev, usr: d.usr, item: d.item, t0: d.t0 === FULL.t0 ? "" : d.t0, t1: d.t1 === FULL.t1 ? "" : d.t1 });
    setOpen(false);
  };
  const pick = (k: "dev" | "usr" | "item", label: string, all: string, list: string[]) => (
    <label>
      {label}
      <select style={{ width: "100%" }} value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}>
        <option value="">{all}</option>
        {list.map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <div className="filters no-print j-bar">
        <label>
          Period
          <select value={current} onChange={(e) => { const p = presets.find((x) => x.key === e.target.value); if (p) go({ from: p.from, to: p.to }); }}>
            <option value="custom" disabled={current !== "custom"}>Custom period</option>
            {presets.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
        <div className="j-days">
          <RangePicker from={params.from} to={params.to} presets={presets} today={today} path={path} keep={keep} />
        </div>
        <label>
          Compare with
          <select value={params.cmp} onChange={(e) => go({ cmp: e.target.value })}>
            {compares.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </label>
        <button type="button" className={badge ? "btn-quiet j-more on" : "btn-quiet j-more"} onClick={show}>
          <SlidersHorizontal aria-hidden="true" />
          More filters
          {badge > 0 && <span className="j-badge">{badge}</span>}
        </button>
        <span className="j-grow" />
        <a href={pdfHref} target="_blank" rel="noreferrer" className="btn-quiet">
          <FileText aria-hidden="true" />
          PDF file
        </a>
        <button type="button" className="btn-quiet" onClick={() => window.print()}>
          <Printer aria-hidden="true" />
          Print
        </button>
      </div>

      {open && (
        <div className="modal-backdrop no-print" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="modal wide" role="dialog" aria-modal="true" aria-label="More filters">
            <div className="modal-head">
              <div>
                <h2>More filters</h2>
                <span className="muted">Narrows whole sales, so every section still adds up.</span>
              </div>
              <button type="button" className="modal-x" aria-label="Close" onClick={() => setOpen(false)}>×</button>
            </div>
            <div className="modal-body">
              <div className="modal-row">
                {pick("dev", "Till", "All tills", facets.devices)}
                {pick("usr", "Rung up by", "Everyone", facets.users)}
              </div>
              <div className="modal-row">
                {pick("item", `With the ${itemWord}`, "Any", facets.items)}
                <div>
                  <label style={{ marginBottom: 0 }}>Time of day</label>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
                    <input type="time" aria-label="From time" value={draft.t0 || FULL.t0} onChange={(e) => setDraft({ ...draft, t0: e.target.value })} />
                    <span className="muted">→</span>
                    <input type="time" aria-label="To time" value={draft.t1 || FULL.t1} onChange={(e) => setDraft({ ...draft, t1: e.target.value })} />
                  </div>
                </div>
              </div>
              <p className="muted" style={{ fontSize: 12.5 }}>
                A sale is kept or dropped as a whole. Filtering to a {itemWord} keeps the sales that contain it, with their other lines too,
                otherwise the sections would stop agreeing with each other.
              </p>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn-quiet" onClick={() => apply({ dev: "", usr: "", item: "", t0: "", t1: "" })}>Clear all</button>
              <span className="spacer" />
              <button type="button" className="btn-quiet" onClick={() => setOpen(false)}>Back</button>
              <button type="button" className="btn" onClick={() => apply(draft)}>Validate</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
