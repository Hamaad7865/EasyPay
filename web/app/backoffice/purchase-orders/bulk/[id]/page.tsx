import Link from "next/link";
import { notFound } from "next/navigation";
import { isLimited, onlyFor } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { act, Refused, text, UUID } from "@/lib/action";
import { branches } from "@/lib/branch";
import { BULK_STATUS, type BulkStatus, splitNow } from "@/lib/bulk";
import { ORDER_STATUS, ORDER_TONE, type OrderStatus } from "@/lib/orders";
import { loadSettings, money } from "@/lib/settings";
import { units } from "@/lib/stock";
import { sendOptions, TRANSFER_STATUS } from "@/lib/transfers";
import { Submit } from "../../../busy";
import { PrintButton } from "../../../reports/print-button";
import { Card, Flash, PageHead, type Search } from "../../../ui";
import { BulkEditor, type BulkOption, type BulkStart } from "../editor";
import { DAY, mayOf, orderLinesOf, PATH, splitLinesOf, told } from "../shared";
import { SplitForm, type SplitLine } from "../split-form";
import { Where } from "../where";

const gone = () => new Refused("That order is no longer there.");

// The draft, saved. The button pressed says what follows: nothing, filling it from what the branches are low on, or
// sending it.
async function save(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("stock.receive", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw gone();
    const supplier = String(f.get("supplier") ?? "");
    if (!UUID.test(supplier)) throw new Refused("Pick the supplier the order is for.");
    const deliver = f.get("deliver") === "one" ? "one" : "each";
    const to = String(f.get("deliver_to") ?? "");
    if (deliver === "one" && !UUID.test(to)) throw new Refused("Pick the branch it is all delivered to.");
    const day = String(f.get("expected") ?? "");
    const then = String(f.get("then") ?? "");
    const lines = orderLinesOf(f);
    return told(async () => {
      await c.query(`select bulk_save($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`, [
        ctx.tenantId, ctx.employeeId, id, supplier, deliver, deliver === "one" ? to : null, DAY.test(day) ? day : null, text(f, "note", 200) || null, JSON.stringify(lines),
      ]);
      if (then === "low") {
        const n = (await c.query(`select bulk_fill_low($1, $2, $3) as n`, [ctx.tenantId, ctx.employeeId, id])).rows[0].n as number;
        return n === 0 ? "Saved. No branch is at or below its reorder level for anything else of this supplier's." : `Saved, and ${n} ${n === 1 ? "quantity" : "quantities"} added from what the branches are low on. Check them.`;
      }
      if (then === "send") {
        const n = (await c.query(`select bulk_send($1, $2, $3) as n`, [ctx.tenantId, ctx.employeeId, id])).rows[0].n as number;
        return `Order sent. Print it, or save it as a PDF, for the supplier. ${deliver === "one" ? "The branch it is delivered to receives it, then its parts are sent on from here." : n === 1 ? "The branch receives it." : `Each of the ${n} branches receives its own part.`}`;
      }
      return "Order saved.";
    });
  });
}

async function cancel(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("stock.receive", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw gone();
    await told(() => c.query(`select bulk_cancel($1, $2, $3)`, [ctx.tenantId, ctx.employeeId, id]));
    return "Order cancelled, at every branch.";
  });
}

async function split(f: FormData) {
  "use server";
  const id = String(f.get("id") ?? "");
  await act("stock.adjust", `${PATH}/${id}`, async (c, ctx) => {
    if (!UUID.test(id)) throw gone();
    const lines = splitLinesOf(f);
    const n = (await told(() => c.query(`select bulk_split($1, $2, $3, $4::jsonb, $5) as n`, [ctx.tenantId, ctx.employeeId, id, JSON.stringify(lines), Number(f.get("seen")) || 0]))).rows[0].n as number;
    return n === 1 ? "Sent: 1 transfer is on its way. The branch receives it when it arrives." : `Sent: ${n} transfers are on their way. Each branch receives its own when it arrives.`;
  });
}

type Head = {
  id: string; number: string; status: BulkStatus; supplier_id: string; supplier: string | null; supplier_phone: string | null; supplier_email: string | null;
  deliver: "each" | "one"; deliver_to: string | null; expected: string | null; note: string | null; made_on: string; sent_on: string | null; by: string | null;
};
type Line = { id: string; item_id: string; variant_id: string | null; name: string; variant: string | null; sku: string | null; unit_cost: string; at: Record<string, number> };
type Child = { id: string; number: string; status: OrderStatus; store_id: string; units: string; total: string; got: string };
type Got = { item_id: string; variant_id: string | null; got: number; held: number };
type Sent = { id: string; number: string; status: string; to_store: string; lines: { item: string; variant: string | null; qty: number }[] };
type Place = { id: string; name: string; address: string | null; phone: string | null };

const keyOf = (item: string, variant: string | null) => item + (variant ? ":" + variant : "");
const said = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" }).format(new Date(day + "T00:00:00Z"));

// One order for all branches: written as a draft; sent, it is an order at each branch, or one at the branch it is all
// delivered to; and what arrives there is shared out from here.
export default async function BulkOrderPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await onlyFor("retail");
  if (!UUID.test(id)) notFound();
  const d = await readTenant(ctx, async (c) => {
    const rows = async <T,>(sql: string, more: unknown[] = []) => (await c.query(sql, [ctx.tenantId, id, ...more])).rows as T[];
    const may = await mayOf(c, ctx.employeeId);
    const head = (
      await rows<Head>(
        `select b.id, b.number, b.status, b.supplier_id, s.name as supplier, s.phone as supplier_phone, s.email as supplier_email, b.deliver, b.deliver_to,
                b.expected_on::text as expected, b.note, (b.created_at at time zone z.tz)::date::text as made_on, (b.sent_at at time zone z.tz)::date::text as sent_on, e.name as by
           from bulk_orders b
           cross join lateral (select coalesce((select timezone from stores where tenant_id = b.tenant_id order by created_at, id limit 1), 'UTC') as tz) z
           left join suppliers s on s.tenant_id = b.tenant_id and s.id = b.supplier_id
           left join employees e on e.tenant_id = b.tenant_id and e.id = b.created_by
          where b.tenant_id = $1 and b.id = $2 and b.deleted_at is null`,
      )
    )[0];
    if (!head || !may.view) return null;
    const lines = await rows<Line>(
      `select l.id, l.item_id, l.variant_id, i.name, v.name as variant, coalesce(v.sku, i.sku) as sku, l.unit_cost,
              coalesce((select json_object_agg(p.store_id, p.qty) from bulk_order_splits p where p.tenant_id = l.tenant_id and p.line_id = l.id), '{}'::json) as at
         from bulk_order_lines l
         join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
         left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
        where l.tenant_id = $1 and l.bulk_id = $2 order by lower(i.name), v.name`,
    );
    const children = await rows<Child>(
      `select o.id, o.number, o.status, o.store_id, coalesce(l.units, 0) as units, coalesce(l.total, 0) as total, coalesce(g.got, 0) as got
         from purchase_orders o
         left join lateral (select sum(qty) as units, sum(round(qty::numeric * unit_cost / 1000)) as total from purchase_order_lines where tenant_id = o.tenant_id and order_id = o.id) l on true
         left join lateral (select sum(dl.qty) as got from deliveries dv join delivery_lines dl on dl.tenant_id = dv.tenant_id and dl.delivery_id = dv.id
                             where dv.tenant_id = o.tenant_id and dv.order_id = o.id and dl.order_line_id is not null) g on true
        where o.tenant_id = $1 and o.bulk_id = $2 and o.deleted_at is null order by o.created_at, o.number`,
    );
    // of each product: what has arrived, everywhere, and what the branch it is all delivered to holds now
    const got = await rows<Got>(
      `select l.item_id, l.variant_id,
              coalesce((select sum(dl.qty) from purchase_orders o join purchase_order_lines pl on pl.tenant_id = o.tenant_id and pl.order_id = o.id
                          join delivery_lines dl on dl.tenant_id = pl.tenant_id and dl.order_line_id = pl.id
                         where o.tenant_id = l.tenant_id and o.bulk_id = l.bulk_id and pl.item_id = l.item_id and pl.variant_id is not distinct from l.variant_id), 0)::int as got,
              coalesce((select s.qty from stock_levels s where s.tenant_id = l.tenant_id and s.store_id = $3 and s.item_id = l.item_id and s.variant_id is not distinct from l.variant_id), 0)::int as held
         from bulk_order_lines l where l.tenant_id = $1 and l.bulk_id = $2`,
      [head.deliver_to],
    );
    const sent = await rows<Sent>(
      `select t.id, t.number, t.status, t.to_store,
              (select json_agg(json_build_object('item', l.item_id, 'variant', l.variant_id, 'qty', l.qty)) from stock_transfer_lines l where l.tenant_id = t.tenant_id and l.transfer_id = t.id) as lines
         from stock_transfers t where t.tenant_id = $1 and t.bulk_id = $2 and t.deleted_at is null order by t.created_at, t.number`,
    );
    const mine = await branches(c, ctx.tenantId);
    // who it is for: every branch, for a login that works at every one; else their names, as for a transfer
    const every = (await c.query(`select b.id, b.name, b.address, s.phone from branch_list() b left join stores s on s.id = b.id`)).rows as Place[];
    const draft = head.status === "draft" && may.receive && !isLimited(ctx);
    const suppliers = draft ? ((await c.query(`select id, name from suppliers where tenant_id = $1 and deleted_at is null order by lower(name)`, [ctx.tenantId])).rows as { id: string; name: string }[]) : [];
    let options: BulkOption[] = [];
    if (draft) {
      const cost = new Map(
        (
          await c.query(
            `select i.id::text || coalesce(':' || v.id::text, '') as key, greatest(coalesce(v.cost, i.cost, 0), 0) as cost, coalesce(i.supplier_id = $2, false) as mine
               from items i left join item_variants v on v.tenant_id = i.tenant_id and v.item_id = i.id and v.deleted_at is null
              where i.tenant_id = $1 and i.deleted_at is null`,
            [ctx.tenantId, head.supplier_id],
          )
        ).rows.map((x: { key: string; cost: string; mine: boolean }) => [x.key, x]),
      );
      options = (await sendOptions(c, ctx.tenantId)).map((o) => ({ ...o, cost: Number(cost.get(o.key)?.cost ?? 0), mine: cost.get(o.key)?.mine ?? false }));
    }
    const shop = ((await c.query(`select name from tenants where id = $1`, [ctx.tenantId])).rows[0] as { name: string } | undefined)?.name ?? "";
    return { may, head, lines, children, got, sent, mine, every, draft, suppliers, options, shop, decimals: (await loadSettings(c, ctx.tenantId)).decimals };
  });
  if (!d) notFound();
  const o = d.head;
  const place = new Map(d.every.map((b, i) => [b.id, i]));
  const name = (s: string) => d.every[place.get(s) ?? -1]?.name ?? "A branch that was removed";
  const label = (l: Line) => l.name + (l.variant ? ", " + l.variant : "");
  const rs = (cents: number) => money(cents, d.decimals);
  const showCost = d.may.receive || d.may.costs;
  const orders = d.may.receive && !isLimited(ctx);
  const totalOf = (l: Line) => Object.values(l.at).reduce((a, q) => a + q, 0);
  const worth = (l: Line, q: number) => Math.round((q * Number(l.unit_cost)) / 1000);
  const whole = d.lines.reduce((a, l) => a + worth(l, totalOf(l)), 0);
  const gotOf = new Map(d.got.map((g) => [keyOf(g.item_id, g.variant_id), g]));
  const arrived = d.got.some((g) => g.got > 0);
  // the branches on it, in the company's order
  const on = d.every.filter((b) => d.lines.some((l) => (l.at[b.id] ?? 0) > 0));
  const hub = o.deliver === "one" ? o.deliver_to : null;

  const start: BulkStart[] = d.lines.map((l) => ({
    key: keyOf(l.item_id, l.variant_id), item: l.item_id, variant: l.variant_id, label: label(l), cost: Number(l.unit_cost),
    at: Object.fromEntries(Object.entries(l.at).filter(([s]) => place.has(s)).map(([s, q]) => [String(place.get(s)), q])),
  }));

  // what left for each branch already, less what was called back
  const left = new Map<string, Map<string, number>>();
  for (const t of d.sent) {
    if (t.status === "cancelled") continue;
    for (const l of t.lines ?? []) {
      const k = keyOf(l.item, l.variant);
      const at = left.get(k) ?? new Map<string, number>();
      at.set(t.to_store, (at.get(t.to_store) ?? 0) + l.qty);
      left.set(k, at);
    }
  }
  const splits: SplitLine[] = !hub ? [] : d.lines.flatMap((l) => {
    const key = keyOf(l.item_id, l.variant_id);
    const g = gotOf.get(key);
    const sent = left.get(key) ?? new Map<string, number>();
    const asked = new Map(d.every.filter((b) => (l.at[b.id] ?? 0) > 0).map((b) => [b.id, l.at[b.id]] as [string, number]));
    if (!g || g.got === 0) return [];
    const now = splitNow({ asked, sent, got: g.got, held: g.held }, hub);
    // a branch that has had all it was ordered is not asked about again
    const at = [...asked].filter(([s, q]) => s !== hub && (sent.get(s) ?? 0) < q).map(([s, q]) => ({ store: s, name: name(s), asked: q, sent: sent.get(s) ?? 0, now: now.get(s) ?? 0 }));
    return at.length === 0 ? [] : [{ key, item: l.item_id, variant: l.variant_id, label: label(l), held: g.held, got: g.got, ordered: totalOf(l), at }];
  });
  const canSplit = o.status === "sent" && hub !== null && d.may.adjust && d.mine.some((b) => b.id === hub);
  const dates = [o.sent_on ? `Sent ${said(o.sent_on)}` : `Started ${said(o.made_on)}`, o.expected ? `expected ${said(o.expected)}` : null].filter(Boolean).join(", ");
  const how = hub ? `All of it delivered to ${name(hub)}` : "Delivered to each branch";

  return (
    <div>
      <PageHead title={`Order ${o.number}`} lede={`${o.supplier ?? "A supplier that was removed"}, for ${on.length === 1 ? "1 branch" : `${on.length} branches`}. ${how}. ${dates}.${o.note ? " " + o.note : ""}`}>
        <Link href={PATH} className="btn btn-quiet no-print">Orders for all branches</Link>
        {o.status !== "draft" && <PrintButton />}
      </PageHead>
      <Flash sp={sp} />
      <div className="bo-toolbar no-print">
        <span className={BULK_STATUS[o.status][1]}>{BULK_STATUS[o.status][0]}</span>
        {o.by && <span className="muted">Started by {o.by}</span>}
        <span className="spacer" />
        {orders && o.status !== "cancelled" && !arrived && (
          <form action={cancel}>
            <input type="hidden" name="id" value={o.id} />
            <Submit className="btn-link danger">Cancel the order</Submit>
          </form>
        )}
      </div>

      {d.draft && (
        <form action={save}>
          <input type="hidden" name="id" value={o.id} />
          <Card title="The order">
            <div className="grid-3" style={{ gap: "0 20px" }}>
              <label className="field">
                Supplier
                <select name="supplier" defaultValue={d.suppliers.some((s) => s.id === o.supplier_id) ? o.supplier_id : ""} required>
                  <option value="" disabled>Pick a supplier</option>
                  {d.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <Where branches={d.every} deliver={o.deliver} to={o.deliver_to ?? ""} />
              <label className="field">
                Expected on
                <input type="date" name="expected" defaultValue={o.expected ?? ""} />
              </label>
              <label className="field">
                Note for the supplier
                <input name="note" defaultValue={o.note ?? ""} maxLength={200} />
              </label>
            </div>
          </Card>
          <section className="card flush">
            <div className="card-head">
              <div>
                <h2>What to order</h2>
                <p>Find each product and say how many each branch gets, or add everything of this supplier&apos;s that a branch is low on.</p>
              </div>
              <Submit name="then" value="low" className="btn-quiet btn-sm" formNoValidate>Add what branches are low on</Submit>
            </div>
            <BulkEditor key={d.lines.map((l) => l.id).join()} branches={d.every.map((b) => ({ id: b.id, name: b.name }))} options={d.options} start={start} />
            <div className="card-foot">
              <Submit name="then" value="save" className="btn-quiet">Save the draft</Submit>
              <Submit name="then" value="send">Save and send</Submit>
            </div>
          </section>
          <p className="muted">Sending fixes the order: each branch, or the one it is all delivered to, gets a purchase order to receive. Nothing is sent to the supplier from here: print the order or save it as a PDF.</p>
        </form>
      )}

      {canSplit && splits.length > 0 && (
        <section className="card flush no-print">
          <div className="card-head">
            <div>
              <h2>Send on to the branches</h2>
              <p>What arrived at {name(hub!)}, shared out as it was ordered. Change what you need to.</p>
            </div>
          </div>
          <SplitForm key={d.sent.length + "/" + splits.map((s) => s.got + ":" + s.held).join()} id={o.id} seen={d.sent.length} from={name(hub!)} lines={splits} action={split} />
        </section>
      )}
      {canSplit && !arrived && <p className="note no-print">Once {name(hub!)} has received it, on its purchase order below, you send each branch its part from here.</p>}

      {d.sent.length > 0 && (
        <div className="no-print">
          <Card title="Sent on" flush>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Transfer</th><th>To</th><th>Status</th><th className="num">Units</th></tr></thead>
                <tbody>
                  {d.sent.map((t) => (
                    <tr key={t.id}>
                      <td className="strong"><Link href={`/backoffice/transfers/${t.id}`}>{t.number}</Link></td>
                      <td>{name(t.to_store)}</td>
                      <td><span className={TRANSFER_STATUS[t.status]?.[1] ?? "badge"}>{TRANSFER_STATUS[t.status]?.[0] ?? t.status}</span></td>
                      <td className="num">{units((t.lines ?? []).reduce((a, l) => a + l.qty, 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {d.children.length > 0 && (
        <div className="no-print">
          <Card title={hub ? "The purchase order" : "Each branch's purchase order"} lede={hub ? undefined : "Each branch receives its own. An order that arrives in part stays open for the rest."} flush>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Branch</th><th>Order</th><th>Status</th><th className="num">Ordered</th><th className="num">Arrived</th>{showCost && <th className="num">Total</th>}</tr></thead>
                <tbody>
                  {d.children.map((p) => (
                    <tr key={p.id}>
                      <td>{name(p.store_id)}</td>
                      <td className="strong"><Link href={`/backoffice/purchase-orders/${p.id}`}>{p.number}</Link></td>
                      <td><span className={ORDER_TONE[p.status]}>{ORDER_STATUS[p.status]}</span></td>
                      <td className="num">{units(Number(p.units))}</td>
                      <td className="num">{Number(p.got) > 0 ? units(Number(p.got)) : <span className="muted">None</span>}</td>
                      {showCost && <td className="num">{rs(Number(p.total))}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}

      {!d.draft && (
        <>
          {/* the supplier's copy: who it is from and for, the whole of it, then what goes where */}
          <div className="print-only">
            <p>
              <strong>{d.shop}</strong>
              <br />
              To: {[o.supplier, o.supplier_phone, o.supplier_email].filter(Boolean).join(", ")}
              {hub && (
                <>
                  <br />
                  Deliver all of it to: {[name(hub), d.every[place.get(hub) ?? -1]?.address, d.every[place.get(hub) ?? -1]?.phone].filter(Boolean).join(", ")}
                </>
              )}
            </p>
          </div>
          <Card title="What was ordered" flush>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Product</th><th>SKU</th><th className="num">Ordered</th><th className="num no-print">Arrived</th>{showCost && <th className="num">Unit cost</th>}{showCost && <th className="num">Line total</th>}</tr></thead>
                <tbody>
                  {d.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="strong">
                        {label(l)}
                        <span className="sub muted no-print">{on.filter((b) => (l.at[b.id] ?? 0) > 0).map((b) => `${b.name} ${units(l.at[b.id])}`).join(", ")}</span>
                      </td>
                      <td>{l.sku ?? ""}</td>
                      <td className="num">{units(totalOf(l))}</td>
                      <td className="num no-print">{units(gotOf.get(keyOf(l.item_id, l.variant_id))?.got ?? 0)}</td>
                      {showCost && <td className="num">{rs(Number(l.unit_cost))}</td>}
                      {showCost && <td className="num strong">{rs(worth(l, totalOf(l)))}</td>}
                    </tr>
                  ))}
                  {d.lines.length === 0 && <tr><td colSpan={showCost ? 6 : 4} className="muted">No products on this order.</td></tr>}
                </tbody>
                {showCost && d.lines.length > 0 && (
                  <tfoot><tr><td className="strong" colSpan={3}>Order total</td><td className="no-print" /><td /><td className="num strong">{rs(whole)}</td></tr></tfoot>
                )}
              </table>
            </div>
          </Card>
          {!hub && (
            <div className="print-only">
              {on.map((b) => (
                <section key={b.id} style={{ breakInside: "avoid", marginTop: 18 }}>
                  <h2>Deliver to {b.name}</h2>
                  <p style={{ margin: "2px 0 6px" }}>{[b.address, b.phone].filter(Boolean).join(", ") || "Ask us for the address"}</p>
                  <table>
                    <thead><tr><th>Product</th><th>SKU</th><th className="num">Quantity</th></tr></thead>
                    <tbody>
                      {d.lines.filter((l) => (l.at[b.id] ?? 0) > 0).map((l) => <tr key={l.id}><td>{label(l)}</td><td>{l.sku ?? ""}</td><td className="num">{units(l.at[b.id])}</td></tr>)}
                    </tbody>
                  </table>
                </section>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
