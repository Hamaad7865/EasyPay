"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Search, X } from "lucide-react";
import { type DtRow, type Sort, groupTotals, pageOf, pickedTotal, rangeIds, searchRows, sortRows, toggleSort } from "@/lib/data-table";
import { money } from "@/lib/settings";

// After EasyUI's Data Table (easyui.site, MIT, Suraj Maurya), in this app's own CSS (eu.css): search, a click on a heading
// to sort, chips that narrow by the way it was paid and say what each came to, a page at a time under a header that stays
// put, rows to tick (shift-click for a run of them) with a bar that slides in saying how many and what they add up to.
// On a phone the table is drawn as cards by phone-tables.tsx, as every table of the back office is.
// The rules are in lib/data-table.ts (tested); the server hands over words, not functions.

export type DtCol = { id: string; label: string; num?: boolean; first?: "asc" | "desc"; nowrap?: boolean };
export type DtCell = { text: string; href?: string; muted?: boolean; strong?: boolean };
export type DtRowIn = DtRow & { cells: Record<string, DtCell> };

const SIZES = [10, 25, 50];

export function DataTable({
  title, tone, cols, rows, decimals, groupWord, empty, noun,
}: {
  title: string;
  tone: "green" | "red";
  cols: DtCol[];
  rows: DtRowIn[];
  decimals: number;
  groupWord: string;
  empty: string;
  noun: string; // "inflow"
}) {
  const reduce = useReducedMotion();
  const [q, setQ] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>({ key: null, dir: "asc" });
  const [size, setSize] = useState(25);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const last = useRef<string | null>(null);
  const shift = useRef(false); // the click that ticked a box said whether shift was held (the change that follows does not)
  const m = (c: number) => money(c, decimals);

  const found = useMemo(() => searchRows(rows, q), [rows, q]);
  const chips = useMemo(() => groupTotals(found), [found]);
  const shown = useMemo(() => sortRows(group ? found.filter((r) => r.group === group) : found, sort.key, sort.dir), [found, group, sort]);
  const at = pageOf(shown.length, page, size);
  const onPage = shown.slice(at.from, at.to);
  const sum = shown.reduce((a, r) => a + r.amount, 0);
  const all = rows.reduce((a, r) => a + r.amount, 0);
  const sel = pickedTotal(rows, picked);
  const filtered = shown.length !== rows.length;

  const tick = (id: string, on: boolean) => {
    const from = shift.current ? last.current : null;
    setPicked((was) => {
      const next = new Set(was);
      const ids = from ? rangeIds(onPage.map((r) => r.id), from, id) : [id];
      for (const x of ids) (on ? next.add(x) : next.delete(x));
      return next;
    });
    last.current = id;
  };
  const allOnPage = onPage.length > 0 && onPage.every((r) => picked.has(r.id));
  const tickPage = (on: boolean) =>
    setPicked((was) => {
      const next = new Set(was);
      for (const r of onPage) (on ? next.add(r.id) : next.delete(r.id));
      return next;
    });
  const reset = () => setPage(1);

  return (
    <section className="card flush eu-dt">
      <div className="card-head">
        <div>
          <h2>{title}</h2>
          <p>{rows.length === 0 ? "" : filtered ? `${shown.length.toLocaleString("en-US")} of ${rows.length.toLocaleString("en-US")} ${noun}s` : `${rows.length.toLocaleString("en-US")} ${noun}${rows.length === 1 ? "" : "s"}`}</p>
        </div>
        <span className={"badge " + tone}>{m(sum)}{filtered && <span className="eu-dt-of"> of {m(all)}</span>}</span>
      </div>

      {rows.length === 0 ? (
        <div className="card-body"><p className="muted" style={{ margin: 0 }}>{empty}</p></div>
      ) : (
        <>
          <div className="eu-dt-bar">
            <label className="eu-dt-find">
              <Search aria-hidden="true" />
              <input type="search" value={q} placeholder={`Search ${noun}s`} aria-label={`Search the ${noun}s`} onChange={(e) => { setQ(e.target.value); reset(); }} />
            </label>
            {chips.length > 1 && (
              <div className="eu-dt-chips" role="group" aria-label={groupWord}>
                <button type="button" className={group === null ? "on" : undefined} aria-pressed={group === null} onClick={() => { setGroup(null); reset(); }}>
                  All <span>{m(found.reduce((a, r) => a + r.amount, 0))}</span>
                </button>
                {chips.map((c) => (
                  <button key={c.group} type="button" className={group === c.group ? "on" : undefined} aria-pressed={group === c.group} onClick={() => { setGroup(group === c.group ? null : c.group); reset(); }}>
                    {c.group} <span>{m(c.cents)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="eu-dt-scroll">
            <table className="eu-dt-table">
              <thead>
                <tr>
                  <th className="eu-dt-tick">
                    <input type="checkbox" aria-label="Tick every row on this page" checked={allOnPage} onChange={(e) => tickPage(e.target.checked)} />
                  </th>
                  {cols.map((c) => {
                    const on = sort.key === c.id;
                    return (
                      <th key={c.id} className={c.num ? "num" : undefined} aria-sort={on ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                        <button type="button" className={"eu-dt-sort" + (on ? " on" : "")} onClick={() => { setSort(toggleSort(sort, c.id, c.first ?? "asc")); reset(); }}>
                          {c.label}
                          {on ? (sort.dir === "asc" ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />) : <ChevronsUpDown aria-hidden="true" />}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {onPage.length === 0 && <tr><td colSpan={cols.length + 1} className="muted">Nothing matches.</td></tr>}
                {onPage.map((r) => (
                  <tr key={r.id} className={picked.has(r.id) ? "on" : undefined}>
                    <td className="eu-dt-tick">
                      <input
                        type="checkbox"
                        aria-label="Tick this row"
                        checked={picked.has(r.id)}
                        onClick={(e) => { shift.current = e.shiftKey; }}
                        onChange={(e) => tick(r.id, e.target.checked)}
                      />
                    </td>
                    {cols.map((c) => {
                      const cell = r.cells[c.id] ?? { text: "" };
                      const body = cell.href ? <Link href={cell.href}>{cell.text}</Link> : cell.text;
                      return (
                        <td key={c.id} className={[c.num ? "num" : "", cell.strong ? "strong" : "", cell.muted ? "muted" : "", c.nowrap ? "nw" : ""].filter(Boolean).join(" ") || undefined}>
                          {body}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="eu-dt-foot">
            <span className="muted">{shown.length === 0 ? "0" : `${at.from + 1}–${at.to}`} of {shown.length.toLocaleString("en-US")}</span>
            <span className="eu-dt-pages">
              <label>
                Rows
                <select value={size} onChange={(e) => { setSize(Number(e.target.value)); reset(); }} aria-label="Rows to a page">
                  {SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <button type="button" className="eu-dt-pg" disabled={at.page <= 1} onClick={() => setPage(at.page - 1)} aria-label="Previous page"><ChevronLeft aria-hidden="true" /></button>
              <span className="eu-dt-pn">Page {at.page} of {at.pages}</span>
              <button type="button" className="eu-dt-pg" disabled={at.page >= at.pages} onClick={() => setPage(at.page + 1)} aria-label="Next page"><ChevronRight aria-hidden="true" /></button>
            </span>
          </div>

          <AnimatePresence>
            {sel.n > 0 && (
              <motion.div
                className="eu-dt-picked"
                role="status"
                initial={reduce ? false : { opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: 12 }}
                transition={{ duration: 0.18 }}
              >
                <strong>{sel.n}</strong> selected <span className="eu-dt-sum">{m(sel.cents)}</span>
                <button type="button" className="btn-quiet btn-sm" onClick={() => setPicked(new Set())}><X aria-hidden="true" /> Clear</button>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      )}
    </section>
  );
}
