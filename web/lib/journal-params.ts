import type { Compare, Filters, Range } from "./journal";

// The sales journal's address is the report's only state, so the page and the PDF read it the same way, here:
// from, to (a day, or today), cmp (what to compare with), till, usr (who rang it up), item, t0 and t1
// (the hours). `receipt` rides the address too (the pop-up over the report) but is not the report: it is never
// read here and never reaches the PDF.

export type RawParams = Record<string, string | string[] | undefined>;
export type Params = { range: Range; cmp: Compare; filters: Filters };

// Self-contained (types only come from journal.ts) so `node web/lib/journal-params.test.mjs` can run it: the day check
// is lib/day.ts's, written once more here for that reason.
const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && s >= "0001-01-01" && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
const COMPARES = ["previous-period", "previous-month", "previous-year"];
const TIME = /^\d{2}:\d{2}$/;
const FULL_DAY = { t0: "00:00", t1: "23:59" };
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const minutes = (v: string) => (TIME.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : undefined);

export function parseParams(sp: RawParams, today: string): Params {
  let from = isDay(first(sp.from)) ? first(sp.from) : today;
  let to = isDay(first(sp.to)) ? first(sp.to) : from;
  // a backwards range is a typo, not a query: read it in the order that works
  if (to < from) [from, to] = [to, from];
  const cmp = (COMPARES.includes(first(sp.cmp)) ? first(sp.cmp) : "none") as Compare;
  return {
    range: { from, to },
    cmp,
    filters: {
      device: first(sp.till) || undefined,
      user: first(sp.usr) || undefined,
      item: first(sp.item) || undefined,
      from: minutes(first(sp.t0)),
      to: minutes(first(sp.t1)),
    },
  };
}

// The address of the report as parsed (the PDF's link and the receipt pop-up's are built from it), with the
// filters as they were written so a full day does not turn into a filter.
export function toQuery(p: Params, sp: RawParams): string {
  const q = new URLSearchParams({ from: p.range.from, to: p.range.to });
  if (p.cmp !== "none") q.set("cmp", p.cmp);
  for (const k of ["till", "usr", "item", "t0", "t1"] as const) {
    const v = first(sp[k]);
    if (v && !(k === "t0" && !minutes(v)) && !(k === "t1" && minutes(v) === undefined)) q.set(k, v);
  }
  return q.toString();
}

// How many filters narrow the report: drives the badge on More filters. A time window of the whole day is none,
// and the till is not in there: it is picked at the top of the page, in plain sight.
export function activeFilters(sp: RawParams): number {
  let n = 0;
  if (first(sp.usr)) n++;
  if (first(sp.item)) n++;
  const t0 = first(sp.t0), t1 = first(sp.t1);
  if ((t0 && t0 !== FULL_DAY.t0) || (t1 && t1 !== FULL_DAY.t1)) n++;
  return n;
}
