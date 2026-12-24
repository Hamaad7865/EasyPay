import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeftRight } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { UUID, uuid } from "@/lib/action";
import { branches } from "@/lib/branch";
import { clock, lists } from "@/lib/report";
import { units } from "@/lib/stock";
import { closeRequest } from "@/lib/stock-between";
import { moved, REQUEST_STATUS } from "@/lib/transfers";
import { Submit } from "../../../busy";
import { Card, Empty, Flash, PageHead, type Search } from "../../../ui";

const LIST = "/backoffice/transfers";

async function close(f: FormData) {
  "use server";
  const id = uuid(f, "id");
  await moved(`${LIST}/requests/${id}`, async (c, ctx) => {
    await closeRequest(c, { tenant: ctx.tenantId, employee: ctx.employeeId }, id, String(f.get("how") ?? ""), String(f.get("why") ?? "").trim().slice(0, 200));
    return `${LIST}/requests/${id}?ok=${encodeURIComponent(f.get("how") === "declined" ? "Declined. The other branch sees why." : "Taken back.")}`;
  });
}

type Head = {
  number: string; at: string; from_store: string; for_store: string; from_name: string; for_name: string; who: string | null; note: string | null;
  status: string; answer: string | null; closed_at: string | null; closer: string | null; transfer_id: string | null; transfer: string | null;
};
type Line = { name: string; variant: string | null; sku: string | null; qty: number; there: number; here: number };

// One request: what is asked for, beside what both branches hold now, and the two answers to it.
export default async function RequestPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Search }) {
  const [{ id }, sp] = [await params, await searchParams];
  if (!UUID.test(id)) notFound();
  const ctx = await tenantContext();
  const d = await readTenant(ctx, async (c) => {
    const may = (await c.query(`select has_perm($1, 'stock.view') as view, has_perm($1, 'stock.adjust') as adjust, has_perm($1, 'stock.receive') as receive`, [ctx.employeeId])).rows[0] as { view: boolean; adjust: boolean; receive: boolean };
    const head = (
      await c.query(
        `select r.number, r.created_at as at, r.from_store, r.for_store, f.name as from_name, o.name as for_name, e.name as who, r.note,
                r.status, r.answer, r.closed_at, k.name as closer, r.transfer_id, t.number as transfer
           from stock_requests r
           join branch_list() f on f.id = r.from_store
           join branch_list() o on o.id = r.for_store
           left join employees e on e.tenant_id = r.tenant_id and e.id = r.employee_id
           left join employees k on k.tenant_id = r.tenant_id and k.id = r.closed_by
           left join stock_transfers t on t.tenant_id = r.tenant_id and t.id = r.transfer_id
          where r.tenant_id = $1 and r.id = $2 and r.deleted_at is null`,
        [ctx.tenantId, id],
      )
    ).rows[0] as Head | undefined;
    const lines = head && may.view
      ? ((
          await c.query(
            `with s as (select * from branch_stock(array(select item_id from stock_request_lines where tenant_id = $1 and request_id = $2)))
             select i.name, v.name as variant, coalesce(v.sku, i.sku) as sku, l.qty,
                    coalesce((select s.qty from s where s.store_id = $3 and s.item_id = l.item_id and s.variant_id is not distinct from l.variant_id), 0) as there,
                    coalesce((select s.qty from s where s.store_id = $4 and s.item_id = l.item_id and s.variant_id is not distinct from l.variant_id), 0) as here
               from stock_request_lines l
               join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
               left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
              where l.tenant_id = $1 and l.request_id = $2 order by i.name, v.name`,
            [ctx.tenantId, id, head.from_store, head.for_store],
          )
        ).rows as Line[])
      : [];
    return { may, head, lines, mine: (await branches(c, ctx.tenantId)).map((b) => b.id), tz: (await lists(c, ctx.tenantId)).tz };
  });
  if (!d.head) notFound();
  const h = d.head;
  const at = clock(d.tz);
  const open = h.status === "open";
  const answers = open && d.may.adjust && d.mine.includes(h.from_store);
  const takesBack = open && (d.may.adjust || d.may.receive) && d.mine.includes(h.for_store);
  return (
    <div>
      <PageHead title={`Request ${h.number}`} lede={`${h.for_name} asks ${h.from_name}, ${at(h.at)}${h.who ? `, by ${h.who}` : ""}.`}>
        <Link href={LIST} className="btn btn-quiet">All transfers</Link>
        {answers && <Link href={`${LIST}/new?request=${id}`} className="btn">Send it</Link>}
      </PageHead>
      <Flash sp={sp} />
      {!d.may.view ? (
        <Empty icon={ArrowLeftRight} title="Your role cannot see stock">Ask the owner to tick See stock on your role, under Roles and permissions.</Empty>
      ) : (
        <>
          <p>
            <span className={REQUEST_STATUS[h.status]?.[1] ?? "badge"}>{REQUEST_STATUS[h.status]?.[0] ?? h.status}</span>
            {h.closed_at && <span className="muted"> {at(h.closed_at)}{h.closer ? `, by ${h.closer}` : ""}</span>}
            {h.transfer_id && <> <Link href={`${LIST}/${h.transfer_id}`}>Transfer {h.transfer ?? ""}</Link></>}
          </p>
          {h.answer && <p className="note warn">{h.answer}</p>}
          {h.note && <p className="muted">Note: {h.note}</p>}
          <Card title="What is asked for" flush>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Product</th><th>Variant</th><th>SKU</th><th className="num">Asked for</th><th className="num">At {h.from_name} now</th><th className="num">At {h.for_name} now</th></tr></thead>
                <tbody>
                  {d.lines.map((l, i) => (
                    <tr key={i}>
                      <td className="strong">{l.name}</td><td>{l.variant ?? ""}</td><td>{l.sku ?? ""}</td>
                      <td className="num strong">{units(l.qty)}</td>
                      <td className="num" style={open && l.there < l.qty ? { color: "var(--red)" } : undefined}>{units(l.there)}</td>
                      <td className="num">{units(l.here)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          {answers && (
            <Card title="Not sending it?" lede={`${h.for_name} sees what you write.`}>
              <form action={close} className="bo-toolbar" style={{ margin: 0 }}>
                <input type="hidden" name="id" value={id} />
                <input type="hidden" name="how" value="declined" />
                <input name="why" required maxLength={200} placeholder="Why, for example: we need it for Saturday" aria-label="Why it is not sent" style={{ flex: "1 1 260px" }} />
                <Submit className="btn-quiet">Decline</Submit>
              </form>
            </Card>
          )}
          {takesBack && (
            <form action={close}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="how" value="cancelled" />
              <Submit className="btn-quiet">Take the request back</Submit>
            </form>
          )}
        </>
      )}
    </div>
  );
}
