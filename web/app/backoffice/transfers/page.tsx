import Link from "next/link";
import { ArrowLeftRight } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { branches, everyBranchOf, pickedOf } from "@/lib/branch";
import { clock, lists } from "@/lib/report";
import { units } from "@/lib/stock";
import { REQUEST_STATUS, TRANSFER_STATUS } from "@/lib/transfers";
import { Card, Empty, Flash, PageHead, type Search } from "../ui";
import { BranchPicker } from "../branch-picker";

const PATH = "/backoffice/transfers";

type Row = {
  id: string; number: string; at: string; from_store: string; to_store: string; from_name: string; to_name: string; who: string | null; note: string | null;
  status: string; lines: number; qty: number; short: number;
};

// Stock between branches: what is on its way and has to be received, what a branch asked for and nobody has
// answered, and every transfer, newest first. Of the branch picked, or of every branch this login works at.
export default async function TransfersPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const d = await readTenant(ctx, async (c) => {
    // the ones this login works at, and every one: a limited login sends to and asks branches it does not work at
    const all = await branches(c, ctx.tenantId);
    const every = await everyBranchOf(c);
    const picked = await pickedOf(all);
    const may = (await c.query(`select has_perm($1, 'stock.view') as view, has_perm($1, 'stock.adjust') as adjust, has_perm($1, 'stock.receive') as receive`, [ctx.employeeId])).rows[0] as { view: boolean; adjust: boolean; receive: boolean };
    const of = (table: string, to: string, more: string, where: string, limit: number) =>
      c.query(
        `select t.id, t.number, t.created_at as at, t.from_store, t.${to} as to_store, f.name as from_name, o.name as to_name, e.name as who, t.note, t.status, ${more}
           from ${table} t
           join branch_list() f on f.id = t.from_store
           join branch_list() o on o.id = t.${to}
           left join employees e on e.tenant_id = t.tenant_id and e.id = t.employee_id
          where t.tenant_id = $1 and t.deleted_at is null and ($2::uuid is null or $2::uuid in (t.from_store, t.${to})) and ${where}
          order by t.created_at desc limit ${limit}`,
        [ctx.tenantId, picked?.id ?? null],
      ).then((r) => r.rows as Row[]);
    const sums = (lines: string, key: string, short: string) =>
      `(select count(*) from ${lines} l where l.tenant_id = t.tenant_id and l.${key} = t.id)::int as lines,
       (select coalesce(sum(l.qty), 0) from ${lines} l where l.tenant_id = t.tenant_id and l.${key} = t.id)::int as qty, ${short} as short`;
    const moved = sums("stock_transfer_lines", "transfer_id", "(select coalesce(sum(l.qty - l.received_qty), 0) from stock_transfer_lines l where l.tenant_id = t.tenant_id and l.transfer_id = t.id)::int");
    const asked = sums("stock_request_lines", "request_id", "0");
    const [rows, way, requests] = may.view
      ? await Promise.all([
          of("stock_transfers", "to_store", moved, "true", 300),
          of("stock_transfers", "to_store", moved, "t.status = 'sent'", 200),
          // the open ones, and what came of the latest others
          of("stock_requests", "for_store", asked, "(t.status = 'open' or t.closed_at > now() - interval '14 days')", 200),
        ])
      : [[], [], []];
    return { all, every, picked, may, rows, way, requests, tz: (await lists(c, ctx.tenantId)).tz };
  });
  const at = clock(d.tz);
  const mine = (id: string) => (d.picked ? d.picked.id === id : d.all.some((b) => b.id === id));
  const moves = d.may.adjust || d.may.receive;
  const head = (
    <PageHead title="Transfers" lede="Stock between branches. It leaves one when it is sent, and is the other's once they say what arrived. A branch that is short can ask another for it.">
      <BranchPicker all={d.all} picked={d.picked?.id ?? null} />
      {d.every.length > 1 && moves && <Link href={`${PATH}/requests/new`} className="btn btn-quiet">Ask a branch</Link>}
      {d.every.length > 1 && d.may.adjust && <Link href={`${PATH}/new`} className="btn">New transfer</Link>}
    </PageHead>
  );
  if (d.every.length < 2) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title="This account has one branch">Stock is sent between branches. EasyPay adds a branch when you open one.</Empty>
      </div>
    );
  }
  if (!d.may.view) {
    return (
      <div>
        {head}
        <Empty icon={ArrowLeftRight} title="Your role cannot see stock">Ask the owner to tick See stock on your role, under Roles and permissions.</Empty>
      </div>
    );
  }
  const table = (rows: Row[], path: string, status: Record<string, [string, string]>, act?: (r: Row) => string | null) => (
    <div className="table-scroll">
      <table>
        <thead>
          <tr><th>Number</th><th>When</th><th>From</th><th>To</th><th className="num">Lines</th><th className="num">Units</th><th>Status</th><th>By</th><th>Note</th>{act && <th />}</tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const go = act?.(r) ?? null;
            return (
              <tr key={r.id}>
                <td className="strong"><Link href={`${path}/${r.id}`}>{r.number}</Link></td>
                <td>{at(r.at)}</td>
                <td>{r.from_name}</td>
                <td>{r.to_name}</td>
                <td className="num">{r.lines}</td>
                <td className="num">{units(r.qty)}</td>
                <td>
                  <span className={status[r.status]?.[1] ?? "badge"}>{status[r.status]?.[0] ?? r.status}</span>
                  {r.short > 0 && <span className="sub neg">{units(r.short)} did not arrive</span>}
                </td>
                <td>{r.who ?? ""}</td>
                <td>{r.note ?? ""}</td>
                {act && <td>{go && <Link href={`${path}/${r.id}`} className="btn-quiet btn-sm">{go}</Link>}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
  return (
    <div>
      {head}
      <Flash sp={sp} />
      {d.way.length > 0 && (
        <Card flush title="On the way" lede="Sent and not received yet: on neither branch's shelf.">
          {table(d.way, PATH, TRANSFER_STATUS, (r) => (moves && mine(r.to_store) ? "Receive" : null))}
        </Card>
      )}
      {d.requests.length > 0 && (
        <Card flush title="Asked for" lede="What a branch asked another for. Nothing moves until the other branch sends it.">
          {table(d.requests, `${PATH}/requests`, REQUEST_STATUS, (r) => (r.status === "open" && d.may.adjust && mine(r.from_store) ? "Answer" : null))}
        </Card>
      )}
      {d.rows.length === 0 ? (
        <Empty icon={ArrowLeftRight} title="Nothing sent yet">{d.may.adjust ? "Send stock from one branch to another with New transfer." : "A transfer made by someone who may adjust stock shows here."}</Empty>
      ) : (
        <Card flush title="Every transfer">{table(d.rows, PATH, TRANSFER_STATUS)}</Card>
      )}
    </div>
  );
}
