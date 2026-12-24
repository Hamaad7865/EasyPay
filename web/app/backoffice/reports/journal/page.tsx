import Link from "next/link";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { hasPremium } from "@/lib/plan";
import { money } from "@/lib/settings";
import { fmtDay, reportStart, today } from "@/lib/report";
import { journalData } from "@/lib/journal-db";
import { buildJournal, COMPARISONS, compareRange, pctChange, presets, type Ref } from "@/lib/journal";
import { activeFilters, parseParams, toQuery } from "@/lib/journal-params";
import { whatsappNumber } from "@/lib/receipt-doc";
import { UUID } from "@/lib/action";
import { pickedOf } from "@/lib/branch";
import { tillOf } from "@/lib/tills";
import { Card, one, PageHead, type Search } from "../../ui";
import { BranchPicker } from "../../branch-picker";
import { TillPicker } from "../../till-picker";
import { Stat } from "../parts";
import { type Line, type Sale, Payments } from "./payments";
import { JournalBar } from "./bar";
import { openReceipt } from "../../receipts/data";
import { ReceiptPopup } from "../../receipts/popup";
import { PaperPreview } from "../../receipt-design/preview";

// The sales journal (Carfectionist's, after Cashmag's "Journal de ventes"):
// one period, money received, broken down five ways that all foot to the
// same total; under Payments, what is still on account. Premium and
// trial (the owner's answer, 2026-10-17); a business on the offline plan has
// no back office of its own, and the platform admin looking in is told so. The address is the
// report's only state, so a link or a print is the same report.

const PATH = "/backoffice/reports/journal";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026-10-20" -> "20 Oct", short enough to sit under a sale number
const shortDay = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1] ?? ""}`;
const qtyText = (q: number) => String(Math.round(q) / 1000);

export default async function SalesJournal({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const shop = ctx.mode === "retail";
  const d = await readTenant(ctx, async (c) => {
    const { l, ok, s } = await reportStart(c, ctx.tenantId, ctx.employeeId);
    const br = (await pickedOf(l.stores))?.id ?? null;
    const t = (await c.query(`select name, plan from tenants where id = $1`, [ctx.tenantId])).rows[0] as { name: string; plan: string | null };
    const now = today(l.tz);
    const { range: { from, to }, cmp, filters: asked } = parseParams(sp, now);
    // a till of the branch picked, or every till
    const till = tillOf(sp, l.tills, br);
    const filters = { ...asked, device: till ?? undefined };
    if (!ok || !hasPremium(t.plan)) return { ok, offline: !hasPremium(t.plan), s, now, from, to, cmp, filters, t, l, br, till };
    const data = await journalData(c, ctx.tenantId, from, to, shop, br, till);
    const label = shop ? `Sales [${t.name}]` : undefined;
    const j = buildJournal({ ...data, filters, shopLabel: label });
    const range = compareRange(cmp, { from, to });
    const prior = range ? buildJournal({ ...(await journalData(c, ctx.tenantId, range.from, range.to, shop, br, till)), filters, shopLabel: label }) : null;
    // a receipt pressed on: its paper opens over the journal
    const askedReceipt = one(sp.receipt);
    const opened = UUID.test(askedReceipt) ? await openReceipt(c, ctx.tenantId, askedReceipt, s, l.stores, shop) : null;
    return { ok, offline: false, s, now, from, to, cmp, filters, t, l, br, till, j, prior, range, data, opened, askedReceipt };
  });
  const head = (
    <PageHead title="Sales journal" lede="One period's takings, broken down by sale method, tax, payment, category and person, every part adding up to the same money received.">
      <BranchPicker all={d.l.stores} picked={d.br} />
      <TillPicker all={d.l.tills} branches={d.l.stores} store={d.br} picked={d.till} />
    </PageHead>
  );
  if (d.offline) return <div>{head}<div className="note">The sales journal comes with Premium. This business is on the offline plan: its sales are on its tablet.</div></div>;
  if (!d.ok || !("j" in d) || !d.j) return <div>{head}<div className="note warn">Your role does not include seeing reports.</div></div>;
  const j = d.j;
  const prior = d.prior ?? null;
  const m = (v: number) => money(v, d.s.decimals);
  // the report's address, as it is: the receipt pop-up and the PDF hang off it
  const base = toQuery({ range: { from: d.from, to: d.to }, cmp: d.cmp, filters: d.filters }, sp);
  const label = d.from === d.to ? fmtDay(d.from) : `${fmtDay(d.from)} to ${fmtDay(d.to)}`;
  const delta = (now: number, prev: number) => {
    const p = pctChange(now, prev);
    return p === null ? "new" : `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p).toFixed(1)}%`;
  };
  const priorCell = (now: number, prev: number | undefined) => (prior ? <td className="num muted">{m(prev ?? 0)} <span className="sub">{delta(now, prev ?? 0)}</span></td> : null);
  const priorHead = prior ? <th className="num">Before</th> : null;
  const find = <T extends { label: string }>(rows: T[] | undefined, l: string) => rows?.find((r) => r.label === l);
  const merged = <T extends { label: string }>(now: T[], prev: T[] | undefined, zero: (l: string) => T) => (prev ? [...now, ...prev.filter((p) => !now.some((x) => x.label === p.label)).map((p) => zero(p.label))] : now);
  // the Payments card's lines, written out for its part that opens them
  const sales = (list: Ref[]): Sale[] =>
    list.slice(0, 200).map((r) => ({
      id: r.id, kind: r.kind, number: r.number,
      href: r.kind === "invoice" ? `/backoffice/invoices/${r.id}` : `/backoffice/receipts?q=${encodeURIComponent(r.number)}`,
      open: r.kind === "invoice" ? `/backoffice/invoices/${r.id}` : `${PATH}?${base}&receipt=${r.id}`,
      customer: r.customer, billed: r.earlier ? shortDay(r.day) : null,
      items: r.items.map((i) => ({ name: i.name, qty: qtyText(i.qty) })), amount: m(r.cents),
    }));
  const was = (now: number, prev: number | undefined) => (prior ? { amount: m(prev ?? 0), change: delta(now, prev ?? 0) } : undefined);
  const methods = j.payments.map((r) => ({ label: r.label, count: r.refs.length, n: r.n, amount: m(r.cents), before: was(r.cents, find(prior?.payments, r.label)?.cents), sales: sales(r.refs) }));
  const after: Line[] = [];
  if (j.onAccount !== 0 || (prior?.onAccount ?? 0) !== 0)
    after.push({ label: "On account (not yet paid)", note: `of ${m(j.sold)} sold`, tone: "owed", divider: true, count: j.onAccountRefs.length, amount: m(j.onAccount), before: was(j.onAccount, prior?.onAccount), sales: sales(j.onAccountRefs) });
  const dep = d.data!.deposits;
  // deposits (a shop's): money that came in on goods not yet collected, so not in any figure above; each is listed
  if (shop && (dep.taken !== 0 || dep.back !== 0))
    after.push({
      label: "Deposits / part payments", tone: "muted", divider: true,
      note: `Not in the total: the goods were not collected yet. ${m(dep.taken)} taken, ${m(dep.back)} given back.`,
      count: dep.list.length, amount: m(dep.taken - dep.back),
      sales: dep.list.map((x) => ({
        id: x.id, kind: "deposit" as const, number: x.number, href: null, open: null, customer: x.customer, billed: null,
        status: x.status === "collected" ? "collected" : x.status === "cancelled" ? "cancelled" : "open",
        items: [], amount: m(x.taken - x.back),
      })),
    });
  const earlierLine: Line | null = j.earlier !== 0 || (prior?.earlier ?? 0) !== 0
    ? { label: "Settled earlier bills", count: j.earlierRefs.length, amount: m(j.earlier), before: was(j.earlier, prior?.earlier), sales: sales(j.earlierRefs) }
    : null;
  const p = presets(d.now);
  const f = d.data!.facets;
  const presetRows = p.map((x) => ({ key: x.key, label: x.label, from: x.range.from, to: x.range.to }));
  const compares = COMPARISONS.map((x) => {
    const r = compareRange(x.key, { from: d.from, to: d.to });
    return { key: x.key, label: r ? `${x.label} · ${r.from === r.to ? fmtDay(r.from) : `${fmtDay(r.from)} to ${fmtDay(r.to)}`}` : x.label };
  });
  const o = d.opened ?? null;
  const longOf = new Intl.DateTimeFormat("en-GB", { timeZone: d.l.tz, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const closeHref = `${PATH}?${base}`;
  return (
    <div>
      {head}
      <JournalBar
        path={PATH}
        params={{ from: d.from, to: d.to, cmp: d.cmp, till: d.till ?? "", usr: one(sp.usr), item: one(sp.item), t0: one(sp.t0), t1: one(sp.t1) }}
        presets={presetRows} today={d.now} compares={compares} facets={f}
        itemWord={shop ? "product" : "item"} badge={activeFilters(sp)} pdfHref={`${PATH}/pdf?${base}`}
      />

      <div style={{ marginBottom: 14 }}>
        <div className="muted" style={{ fontSize: 12, fontWeight: 700, letterSpacing: "0.1em", textTransform: "uppercase" }}>{d.t.name}</div>
        <h2 style={{ margin: "2px 0 0" }}>{label}</h2>
        {prior && d.range && <div className="muted">compared with {d.range.from === d.range.to ? fmtDay(d.range.from) : `${fmtDay(d.range.from)} to ${fmtDay(d.range.to)}`}</div>}
        <div className="muted" style={{ fontSize: 12.5 }}>
          Cash basis: every figure is money received in these days, whatever sale it paid for. A sale put on a customer&apos;s account counts the day it is paid.
        </div>
        {d.till && (
          <div className="muted" style={{ fontSize: 12.5 }}>
            One till: the sales rung up on it and the money paid on them, also when a customer paid their account at another till. Invoices are not made on a till, so they are left out.
          </div>
        )}
      </div>

      <div className="stats three">
        <Stat label="Sales that took money" value={String(j.bills)} note={prior ? `${prior.bills} before · ${delta(j.bills, prior.bills)}` : undefined} />
        <Stat label="Total received incl. tax" value={m(j.incl)} note={`Average ${m(j.avg)}` + (prior ? ` · ${m(prior.incl)} before · ${delta(j.incl, prior.incl)}` : "")} />
        <Stat label="Customers" value={String(j.clients)} note={j.clients ? `${m(j.clientIncl)} received · average ${m(j.clientAvg)}` : "No named customer"} />
      </div>
      {d.data!.unplaced !== 0 && (
        <div className="note warn">
          <strong>{m(d.data!.unplaced)} paid on accounts in these days is left out of every figure.</strong>It was put on a sale the server does not hold. See Accounts, Exceptions.
        </div>
      )}

      <Card title="Sale methods" flush>
        <div className="j-scroll"><table>
          <thead><tr><th>Sale method</th><th className="num">Sales</th><th className="num">Excl. tax</th><th className="num">Incl. tax</th>{priorHead}</tr></thead>
          <tbody>
            {merged(j.methods, prior?.methods, (l) => ({ label: l, n: 0, excl: 0, incl: 0 })).map((r) => (
              <tr key={r.label}><td className="strong">{r.label}</td><td className="num">{r.n}</td><td className="num">{m(r.excl)}</td><td className="num strong">{m(r.incl)}</td>{priorCell(r.incl, find(prior?.methods, r.label)?.incl)}</tr>
            ))}
          </tbody>
          <tfoot><tr><td>Total</td><td className="num">{j.bills}</td><td className="num">{m(j.excl)}</td><td className="num">{m(j.incl)}</td>{priorCell(j.incl, prior?.incl)}</tr></tfoot>
        </table></div>
      </Card>

      <Card title="Taxes" flush>
        <div className="j-scroll"><table>
          <thead><tr><th>Label</th><th className="num">Rate</th><th className="num">Tax</th><th className="num">Discount</th><th className="num">Excl. tax</th><th className="num">Incl. tax</th>{priorHead}</tr></thead>
          <tbody>
            {j.taxes.map((r) => (
              <tr key={r.label}>
                <td className="strong">{r.name}</td>
                <td className="num muted">{r.pct}</td>
                <td className="num">{m(r.tax)}</td>
                <td className="num" style={{ fontStyle: "italic", color: r.discount ? "var(--amber)" : undefined }}>{r.discount ? m(r.discount) : "—"}</td>
                <td className="num">{m(r.excl)}</td>
                <td className="num strong">{m(r.incl)}</td>
                {priorCell(r.incl, find(prior?.taxes, r.label)?.incl)}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td>Total</td><td /><td className="num">{m(j.vat)}</td><td className="num">{j.taxes.some((t) => t.discount) ? m(j.taxes.reduce((a, t) => a + t.discount, 0)) : "—"}</td><td className="num">{m(j.excl)}</td><td className="num">{m(j.incl)}</td>{priorCell(j.incl, prior?.incl)}</tr></tfoot>
        </table></div>
      </Card>

      <Card title="Payments" flush>
        <Payments methods={methods} total={{ label: "Total", amount: m(j.received), before: was(j.received, prior?.received), sales: [] }} after={after} compared={!!prior} />
      </Card>

      {/* Money that arrived in these days but settled a sale made earlier. It IS in the Payments total (the drawer took it);
          it stands apart so the takings and the days' sales reconcile by eye: this is why the two can differ. */}
      {earlierLine && (
        <Card title="Settled earlier bills" lede="Money received in these days on sales made before them. It is already in the Payments total.">
          <Payments first="Bill" methods={[earlierLine]} total={{ label: "Total", amount: m(j.earlier), before: was(j.earlier, prior?.earlier), sales: [] }} after={[]} compared={!!prior} />
        </Card>
      )}

      <Card title="Categories" flush>
        <div className="j-scroll"><table>
          <thead><tr><th>Category</th><th className="num">Quantity</th><th className="num">%</th><th className="num">Excl. tax</th><th className="num">Incl. tax</th>{priorHead}</tr></thead>
          <tbody>
            {merged(j.categories, prior?.categories, (l) => ({ label: l, qty: 0, pct: 0, excl: 0, incl: 0 })).map((r) => (
              <tr key={r.label}>
                <td className="strong">{r.label}</td>
                <td className="num">{Number.isInteger(r.qty / 1000) ? r.qty / 1000 : (r.qty / 1000).toFixed(2)}</td>
                <td className="num muted">{r.pct.toFixed(2)}%</td>
                <td className="num">{m(r.excl)}</td>
                <td className="num strong">{m(r.incl)}</td>
                {priorCell(r.incl, find(prior?.categories, r.label)?.incl)}
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td>Total</td><td /><td /><td className="num">{m(j.excl)}</td><td className="num">{m(j.incl)}</td>{priorCell(j.incl, prior?.incl)}</tr></tfoot>
        </table></div>
      </Card>

      <Card title="People" lede="Who took the money" flush>
        <div className="j-scroll"><table>
          <thead><tr><th>Person</th><th className="num">Sales</th><th className="num">Excl. tax</th><th className="num">Incl. tax</th>{priorHead}</tr></thead>
          <tbody>
            {merged(j.users, prior?.users, (l) => ({ label: l, n: 0, excl: 0, incl: 0 })).map((r) => (
              <tr key={r.label}><td className="strong">{r.label}</td><td className="num">{r.n}</td><td className="num">{m(r.excl)}</td><td className="num strong">{m(r.incl)}</td>{priorCell(r.incl, find(prior?.users, r.label)?.incl)}</tr>
            ))}
          </tbody>
          <tfoot><tr><td>Total</td><td /><td className="num">{m(j.excl)}</td><td className="num">{m(j.incl)}</td>{priorCell(j.incl, prior?.incl)}</tr></tfoot>
        </table></div>
      </Card>
      {d.askedReceipt && !o && <div className="note warn">That receipt is not there any more. It may have been removed.</div>}
      {o && (
        <ReceiptPopup
          key={o.id}
          title={`${o.type === "refund" ? "Refund" : "Receipt"} ${o.number}`}
          subtitle={[longOf.format(new Date(o.at)), o.store_name, o.till, o.customer?.name].filter(Boolean).join(" · ")}
          close={closeHref}
          text={o.text}
          whatsapp={whatsappNumber(o.customer?.phone)}
          email={o.customer?.email ?? null}
          subject={`${o.type === "refund" ? "Refund" : "Receipt"} ${o.number}`}
          foot={<Link href={`/backoffice/receipts?q=${encodeURIComponent(o.number)}`} className="btn-quiet">Open in Receipts to correct or sign off</Link>}
        >
          <div className="rc-paper">
            <PaperPreview lines={o.paper.lines} columns={48} logo={o.paper.logo} logoAt={o.paper.logoAt} logoAlign={o.paper.logoAlign} />
            <p className="muted rc-paper-note">A copy, as the till prints one.</p>
          </div>
        </ReceiptPopup>
      )}
    </div>
  );
}
