import Link from "next/link";
import { notFound } from "next/navigation";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID, uuid } from "@/lib/action";
import { branches } from "@/lib/branch";
import { parseUnits } from "@/lib/orders";
import { clock, lists } from "@/lib/report";
import { units } from "@/lib/stock";
import { moved, TRANSFER_STATUS } from "@/lib/transfers";
import { Submit } from "../../busy";
import { Card, Empty, Flash, PageHead, type Search } from "../../ui";
import { PrintButton } from "../../reports/print-button";
import { ArrowLeftRight } from "lucide-react";

const LIST = "/backoffice/transfers";

// What arrived, line by line: a line is a field got_<its id>, filled with what was sent.
async function receive(f: FormData) {
  "use server";
  const id = uuid(f, "id");
  await moved(`${LIST}/${id}`, async (c, ctx) => {
    const got = [...f.entries()].filter(([k]) => k.startsWith("got_")).map(([k, v]) => {
      const line = k.slice(4);
      const qty = String(v).trim() === "" ? null : parseUnits(String(v));
      if (!UUID.test(line) || qty === null) throw new Error("Type how many arrived, as a number, 0 for none.");
      return { line, qty };
    });
    const short = (await c.query(`select stock_transfer_receive($1, $2, $3, $4::jsonb) as n`, [ctx.tenantId, ctx.employeeId, id, JSON.stringify(got)])).rows[0].n as number;
    return `${LIST}/${id}?ok=${encodeURIComponent(short > 0 ? `Received. What did not arrive is written off as lost, on ${short} ${short === 1 ? "line" : "lines"}.` : "Received. It is in your stock.")}`;
  });
}

async function callBack(f: FormData) {
  "use server";
  const id = uuid(f, "id");
  await moved(`${LIST}/${id}`, async (c, ctx) => {
    await c.query(`select stock_transfer_cancel($1, $2, $3)`, [ctx.tenantId, ctx.employeeId, id]);
    return `${LIST}/${id}?ok=${encodeURIComponent("Called back. It is in your stock again.")}`;
  });
}

type Head = {
  number: string; at: string; from_store: string; to_store: string; from_name: string; from_address: string | null; to_name: string; to_address: string | null;
  who: string | null; note: string | null; status: string; closed_at: string | null; closer: string | null;
};
type Line = { id: string; name: string; variant: string | null; sku: string | null; qty: number; received_qty: number | null };

// A transfer's note: what goes with the goods, to be printed and signed at both ends; and, while it is on its way,
// where the receiving branch says what arrived (0161).
export default async function TransferNote({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
  const [{ id }, sp] = [await params, await searchParams];
  if (!UUID.test(id)) notFound();
  const ctx = await tenantContext();
  const d = await readTenant(ctx, async (c) => {
    const may = (await c.query(`select has_perm($1, 'stock.view') as view, has_perm($1, 'stock.adjust') as adjust, has_perm($1, 'stock.receive') as receive`, [ctx.employeeId])).rows[0] as { view: boolean; adjust: boolean; receive: boolean };
    const head = (
      await c.query(
        `select t.number, t.created_at as at, t.from_store, t.to_store, f.name as from_name, f.address as from_address, o.name as to_name, o.address as to_address,
                e.name as who, t.note, t.status, t.closed_at, k.name as closer
           from stock_transfers t
           join branch_list() f on f.id = t.from_store
           join branch_list() o on o.id = t.to_store
           left join employees e on e.tenant_id = t.tenant_id and e.id = t.employee_id
           left join employees k on k.tenant_id = t.tenant_id and k.id = t.closed_by
          where t.tenant_id = $1 and t.id = $2 and t.deleted_at is null`,
        [ctx.tenantId, id],
      )
    ).rows[0] as Head | undefined;
    const lines = head && may.view
      ? ((
          await c.query(
            `select l.id, i.name, v.name as variant, coalesce(v.sku, i.sku) as sku, l.qty, l.received_qty
               from stock_transfer_lines l
               join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
               left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
              where l.tenant_id = $1 and l.transfer_id = $2
              order by i.name, v.name`,
            [ctx.tenantId, id],
          )
        ).rows as Line[])
      : [];
    return { may, head, lines, mine: (await branches(c, ctx.tenantId)).map((b) => b.id), tz: (await lists(c, ctx.tenantId)).tz };
  });
  if (!d.head) notFound();
  const h = d.head;
  const at = clock(d.tz);
  const total = d.lines.reduce((a, l) => a + l.qty, 0);
  const onWay = h.status === "sent";
  const receives = onWay && (d.may.adjust || d.may.receive) && d.mine.includes(h.to_store);
  const sender = onWay && d.may.adjust && d.mine.includes(h.from_store);
  // what arrived is a column once it has been said, or while it can be
  const told = d.lines.some((l) => l.received_qty !== null);
  const list = (
    <Card title="What was sent" lede={receives ? "Change a line that did not arrive whole. What is missing is written off as lost, so it shows in the Losses report." : undefined} flush>
      <table>
        <thead><tr><th>Product</th><th>Variant</th><th>SKU</th><th className="num">Sent</th>{(receives || told) && <th className="num">Arrived</th>}</tr></thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id}>
              <td className="strong">{l.name}</td><td>{l.variant ?? ""}</td><td>{l.sku ?? ""}</td><td className="num">{units(l.qty)}</td>
              {receives ? (
                <td className="num"><input className="narrow" name={`got_${l.id}`} inputMode="decimal" required defaultValue={String(l.qty / 1000)} aria-label={`How many of ${l.name}${l.variant ? ", " + l.variant : ""} arrived`} /></td>
              ) : told ? (
                <td className="num" style={(l.received_qty ?? l.qty) < l.qty ? { color: "var(--red)" } : undefined}>{units(l.received_qty ?? l.qty)}</td>
              ) : null}
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={3}>Total</td><td className="num">{units(total)}</td>{(receives || told) && <td className="num">{told ? units(d.lines.reduce((a, l) => a + (l.received_qty ?? l.qty), 0)) : ""}</td>}</tr></tfoot>
      </table>
      {receives && <div className="card-foot"><Submit>Receive</Submit></div>}
    </Card>
  );
  return (
    <div>
      <PageHead title={`Transfer ${h.number}`} lede={`From ${h.from_name} to ${h.to_name}, ${at(h.at)}${h.who ? `, by ${h.who}` : ""}.`}>
        <Link href={LIST} className="btn btn-quiet">All transfers</Link>
        <PrintButton />
      </PageHead>
      <Flash sp={sp} />
      {!d.may.view ? (
        <Empty icon={ArrowLeftRight} title="Your role cannot see stock">Ask the owner to tick See stock on your role, under Roles and permissions.</Empty>
      ) : (
        <>
          <p>
            <span className={TRANSFER_STATUS[h.status]?.[1] ?? "badge"}>{TRANSFER_STATUS[h.status]?.[0] ?? h.status}</span>
            {h.closed_at && <span className="muted"> {at(h.closed_at)}{h.closer ? `, by ${h.closer}` : ""}</span>}
          </p>
          <div className="grid-2">
            <Card title="From">
              <p style={{ margin: 0 }}><strong>{h.from_name}</strong>{h.from_address ? <><br />{h.from_address}</> : null}</p>
            </Card>
            <Card title="To">
              <p style={{ margin: 0 }}><strong>{h.to_name}</strong>{h.to_address ? <><br />{h.to_address}</> : null}</p>
            </Card>
          </div>
          {h.note && <p className="muted">Note: {h.note}</p>}
          {receives ? <form action={receive}><input type="hidden" name="id" value={id} />{list}</form> : list}
          {sender && (
            <form action={callBack} style={{ marginTop: 12 }}>
              <input type="hidden" name="id" value={id} />
              <Submit className="btn-quiet">Call it back</Submit>
              <span className="muted"> It did not go, or was sent by mistake: it returns to {h.from_name}&apos;s stock.</span>
            </form>
          )}
          <div className="grid-2" style={{ marginTop: 28 }}>
            <p>Sent by: ______________________________</p>
            <p>Received by: ______________________________</p>
          </div>
        </>
      )}
    </div>
  );
}
