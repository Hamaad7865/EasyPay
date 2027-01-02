import { voidGift } from "@/lib/gift-receipts";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Gift } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { act, int, on, Refused, text, uuid } from "@/lib/action";
import { GIFT_BUILD } from "@/lib/pos";
import { loadSettings, notOnYet, olderThan, saveSettings } from "@/lib/settings";
import { clock, fmtDay, fmtQty, lists } from "@/lib/report";
import { Card, Empty, Flash, one, PageHead, type Search } from "../ui";
import { Submit } from "../busy";
import { Glide } from "../eu/glide";

// A shop's gift receipts (migration 0167): a sale's slip without its prices,
// printed at the till for whoever is given the goods to exchange them with.
// Here they are counted and listed, one is cancelled with a reason, and the
// shop says how its tills give them. A slip already printed keeps the date on
// it: a change of settings is for the next one.

const PATH = "/backoffice/gift-receipts";

const TABS = [
  ["open", "Can be exchanged"],
  ["used", "Exchanged"],
  ["expired", "Expired"],
  ["void", "Cancelled"],
] as const;

type Row = {
  id: string;
  code: string;
  branch: string;
  printed_at: string;
  valid_to: string;
  status: "open" | "used" | "void";
  lines: { name: string; qty: number; back: number }[];
  printed_by: string | null;
  receipt_no: string;
  refund_no: string | null;
  exchanged: boolean;
  used_at: string | null;
  void_reason: string | null;
  voided_at: string | null;
  voided_by: string | null;
};

async function cancelGift(f: FormData) {
  "use server";
  await act("settings.device", PATH, async (c, ctx) => {
    if (ctx.mode !== "retail") throw new Refused("Gift receipts are a shop's.");
    const id = uuid(f, "id");
    const reason = text(f, "reason", 200);
    if (reason.length < 3) throw new Refused("Say why the gift receipt is cancelled.");
    try {
      await voidGift(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, id, reason);
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      if (m.includes("gift-closed")) throw new Refused("That gift receipt was already exchanged or cancelled.");
      if (m.includes("bad-gift")) throw new Refused("That gift receipt no longer exists. Reload the page.");
      throw e;
    }
    return "The gift receipt was cancelled. Each till refuses it from its next sync. The sale itself is as it was.";
  });
}

async function saveGifts(f: FormData) {
  "use server";
  await act("settings.device", PATH + "?tab=settings", async (c, ctx) => {
    if (ctx.mode !== "retail") throw new Refused("Gift receipts are a shop's.");
    await saveSettings(c, ctx.tenantId, {
      giftReceipts: on(f, "giftReceipts") ? "on" : "off",
      giftDays: int(f, "giftDays", 1, 365, 14),
      giftNote: text(f, "giftNote", 300).replace(/\r/g, ""),
      giftDiscounted: f.get("giftDiscounted") === "no" ? "no" : "yes",
    });
    return "Gift receipt settings saved. The tills pick them up the next time they sync.";
  });
}

export default async function GiftReceiptsPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  if (ctx.mode !== "retail") notFound();
  const setting = one(sp.tab) === "settings";
  const show = TABS.find(([k]) => k === one(sp.show))?.[0] ?? "open";
  const q = one(sp.q).trim().slice(0, 60);
  const d = await readTenant(ctx, async (c) => {
    const l = await lists(c, ctx.tenantId);
    const s = await loadSettings(c, ctx.tenantId);
    const may = (await c.query(`select has_perm($1, 'settings.device') as ok`, [ctx.employeeId])).rows[0].ok as boolean;
    if (setting) {
      // every till's build as it last said: one too old to give them is named
      const builds = (
        await c.query(
          `select d.name, a.till_version from pos_devices d join device_activity a on a.tenant_id = d.tenant_id and a.device_id = d.id
            where d.tenant_id = $1 and d.deleted_at is null and a.till_version is not null order by d.name`,
          [ctx.tenantId],
        )
      ).rows as { name: string; till_version: number }[];
      return { l, s, may, builds, sums: null, rows: [] as Row[] };
    }
    // the month is the shop's own, from its first day; a slip's last day is a day in it
    const sums = (
      await c.query(
        `with t as (select (now() at time zone $2)::date as today, date_trunc('month', now() at time zone $2) as since)
         select count(*) filter (where g.printed_at at time zone $2 >= t.since)::int as printed,
                count(*) filter (where g.used_at at time zone $2 >= t.since and exists (select 1 from receipt_payments p join payment_types pt on pt.tenant_id = p.tenant_id and pt.id = p.payment_type_id
                         where p.tenant_id = g.tenant_id and p.receipt_id = g.refund_id and pt.kind = 'exchange'))::int as exchanged,
                count(*) filter (where g.status = 'open' and g.refund_id is null and g.valid_to < t.today and g.valid_to >= t.since::date)::int as expired,
                count(*) filter (where g.status = 'open' and g.valid_to >= t.today)::int as open
           from gift_receipts g, t where g.tenant_id = $1 and g.deleted_at is null`,
        [ctx.tenantId, l.tz],
      )
    ).rows[0] as { printed: number; exchanged: number; expired: number; open: number };
    const rows = (
      await c.query(
        `select g.id, g.code, g.printed_at, g.valid_to::text as valid_to, g.status, g.lines, g.used_at, g.void_reason, g.voided_at,
                st.name as branch, e.name as printed_by, v.name as voided_by, r.number as receipt_no, rf.number as refund_no,
                exists (select 1 from receipt_payments p join payment_types pt on pt.tenant_id = p.tenant_id and pt.id = p.payment_type_id
                         where p.tenant_id = g.tenant_id and p.receipt_id = g.refund_id and pt.kind = 'exchange') as exchanged
           from gift_receipts g
           join receipts r on r.tenant_id = g.tenant_id and r.id = g.receipt_id
           join stores st on st.tenant_id = g.tenant_id and st.id = g.store_id
           left join receipts rf on rf.tenant_id = g.tenant_id and rf.id = g.refund_id
           left join employees e on e.tenant_id = g.tenant_id and e.id = g.printed_by
           left join employees v on v.tenant_id = g.tenant_id and v.id = g.voided_by
          where g.tenant_id = $1 and g.deleted_at is null
            and (case when $2 <> '' then g.code ilike '%' || $2 || '%' or r.number ilike '%' || $2 || '%'
                      when $3 = 'open' then g.status = 'open' and g.valid_to >= (now() at time zone $4)::date
                      when $3 = 'expired' then g.status = 'open' and g.valid_to < (now() at time zone $4)::date
                      else g.status = $3 end)
          order by g.printed_at desc limit 300`,
        [ctx.tenantId, q, show, l.tz],
      )
    ).rows as Row[];
    return { l, s, may, builds: [], sums, rows };
  });
  const at = clock(d.l.tz);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: d.l.tz });
  const many = d.l.stores.length > 1;
  const back = (r: Row) => r.lines.reduce((a, x) => a + x.back, 0);
  const state = (r: Row) => {
    if (r.status === "void") return ["Cancelled", [r.void_reason, [r.voided_by, r.voided_at && at(r.voided_at)].filter(Boolean).join(", ")].filter(Boolean).join(" · ")];
    // all of it back: exchanged, or refunded to the buyer on the sale's own receipt
    if (r.status === "used") return [r.exchanged ? "Exchanged" : "Refunded", [r.refund_no, r.used_at && at(r.used_at)].filter(Boolean).join(" · ")];
    const part = back(r) > 0 ? "Part of it has come back" : "";
    return r.valid_to < today ? ["Expired", part] : ["Can be exchanged", part];
  };
  return (
    <div>
      <PageHead
        title="Gift receipts"
        lede="A receipt without its prices, printed at the till after a sale or from Receipts. Whoever is given the goods brings it back to exchange them, and no cash is given."
      />
      <Flash sp={sp} />
      <div style={{ marginBottom: 16 }}>
        <Glide as="span" className="seg">
          <Link href={PATH} className={setting ? undefined : "on"}>Gift receipts</Link>
          <Link href={`${PATH}?tab=settings`} className={setting ? "on" : undefined}>Settings</Link>
        </Glide>
      </div>
      {setting ? (
        <form action={saveGifts}>
          <Card title="How the tills give them">
            <div className="setting">
              <div>
                <strong>Gift receipts</strong>
                <small>Shows the Gift receipt button at the till. Switched off, no new ones are printed; those already given can still be exchanged.{notOnYet(olderThan(d.builds, GIFT_BUILD))}</small>
              </div>
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" name="giftReceipts" defaultChecked={d.s.giftReceipts === "on"} /> On
              </label>
            </div>
            <div className="setting">
              <div>
                <strong>Days to exchange</strong>
                <small>
                  Counted from the day of the sale; the last day is printed on the slip. After it, someone allowed to refund enters their PIN. Ordinary
                  receipts have their own number of days, under <Link href="/backoffice/settings">Returns</Link> ({d.s.returnDays === 0 ? "always asks" : d.s.returnDays === 1 ? "1 day" : `${d.s.returnDays} days`} now).
                </small>
              </div>
              <label className="check" style={{ margin: 0 }}>
                <input type="number" name="giftDays" min={1} max={365} required defaultValue={d.s.giftDays} style={{ width: 80 }} /> days
              </label>
            </div>
            <div className="setting">
              <div>
                <strong>Goods sold at a discount</strong>
                <small>A price taken down on the line, a promotion, or a discount on the whole sale. Exchanged, they count for what was paid for them.</small>
              </div>
              <Glide className="seg">
                <label>
                  <input type="radio" name="giftDiscounted" value="yes" defaultChecked={d.s.giftDiscounted === "yes"} />
                  Allowed
                </label>
                <label>
                  <input type="radio" name="giftDiscounted" value="no" defaultChecked={d.s.giftDiscounted === "no"} />
                  Left off
                </label>
              </Glide>
            </div>
            <div className="setting">
              <div>
                <strong>Conditions on the slip</strong>
                <small>Printed after “Bring this receipt to exchange.” At most 300 letters. No cash is given on a gift receipt, whatever is written here.</small>
              </div>
              <textarea name="giftNote" rows={4} maxLength={300} defaultValue={d.s.giftNote} aria-label="Conditions on the slip" style={{ width: "100%" }} />
            </div>
          </Card>
          {d.may && <Submit>Save</Submit>}
        </form>
      ) : (
        <>
          <div className="stats">
            {[
              ["Printed this month", d.sums!.printed, "Cancelled ones are counted too"],
              ["Exchanged this month", d.sums!.exchanged, "In full or in part"],
              ["Expired this month", d.sums!.expired, "Nobody brought them back"],
              ["Can be exchanged now", d.sums!.open, "Still inside their date"],
            ].map(([label, value, note]) => (
              <div className="stat" key={label}>
                <div className="stat-label">{label}</div>
                <div className="stat-value">{value}</div>
                <div className="stat-note">{note}</div>
              </div>
            ))}
          </div>
          <form method="get" className="inline" style={{ margin: "16px 0 14px", flexWrap: "wrap" }}>
            <input type="hidden" name="show" value={show} />
            <input name="q" defaultValue={q} placeholder="Gift receipt or receipt number" aria-label="Find a gift receipt" style={{ minWidth: 230 }} />
            <Submit className="btn-quiet btn-sm">Find</Submit>
            <Glide as="span" className="seg">
              {TABS.map(([k, label]) => (
                <Link key={k} href={`${PATH}?show=${k}`} className={!q && show === k ? "on" : undefined}>{label}</Link>
              ))}
            </Glide>
          </form>
          {d.rows.length === 0 ? (
            <Empty icon={Gift} title={q ? "No gift receipt has that number" : show === "open" ? "No gift receipts to exchange" : "Nothing here"}>
              {q
                ? "Look for the number under the bars on the slip, or the number of the sale."
                : show === "open"
                  ? "After a sale, tap Gift receipt at the till. It shows here once the till has synced."
                  : show === "used"
                    ? "Gift receipts whose goods have all come back show here."
                    : show === "expired"
                      ? "Gift receipts past their last exchange date show here."
                      : "Gift receipts cancelled from this page show here."}
            </Empty>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Number</th>
                  <th>Printed</th>
                  {many && <th>Branch</th>}
                  <th>Sale</th>
                  <th>On it</th>
                  <th>Last day</th>
                  <th>State</th>
                  {d.may && <th />}
                </tr>
              </thead>
              <tbody>
                {d.rows.map((r) => {
                  const [what, more] = state(r);
                  return (
                    <tr key={r.id}>
                      <td className="strong">{r.code}</td>
                      <td>{at(r.printed_at)}{r.printed_by && <span className="sub">{r.printed_by}</span>}</td>
                      {many && <td>{r.branch}</td>}
                      <td><Link href={`/backoffice/receipts?q=${encodeURIComponent(r.receipt_no)}`}>{r.receipt_no}</Link></td>
                      <td>
                        {r.lines.map((x, i) => (
                          <div key={i}>{fmtQty(x.qty)} × {x.name}{x.back > 0 && <span className="muted"> ({x.back < x.qty ? `${fmtQty(x.back)} back` : "back"})</span>}</div>
                        ))}
                      </td>
                      <td>{fmtDay(r.valid_to)}</td>
                      <td>{what}{more && <span className="sub">{more}</span>}</td>
                      {d.may && (
                        <td>
                          {what === "Can be exchanged" && (
                            <details>
                              <summary className="muted" style={{ cursor: "pointer", fontSize: 12.5 }}>Cancel</summary>
                              <form action={cancelGift} className="inline" style={{ marginTop: 6 }}>
                                <input type="hidden" name="id" value={r.id} />
                                <input name="reason" placeholder="Why it is cancelled" aria-label="Why it is cancelled" required minLength={3} />
                                <Submit className="btn-quiet btn-sm">Cancel it</Submit>
                              </form>
                            </details>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
}
