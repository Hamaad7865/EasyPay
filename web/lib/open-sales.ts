import type { PoolClient } from "pg";

// The sales (a restaurant's orders) a till has not closed. The bell, the
// day's page and the Sales page count them by this one rule.

// Not taken off the list (0165), or added to since it was.
export const listed = (t: string) =>
  `(${t}.hidden_at is null or exists (select 1 from ticket_lines n where n.tenant_id = ${t}.tenant_id and n.ticket_id = ${t}.id
     and n.voided_at is null and n.deleted_at is null and n.created_at > ${t}.hidden_at))`;

// Something on it is still to pay, or it holds a table. One opened and left
// empty is not counted: nobody is waiting on it.
export const waiting = (t: string) =>
  `${t}.status = 'open' and ${t}.deleted_at is null
   and (${t}.table_id is not null or exists (select 1 from ticket_lines l where l.tenant_id = ${t}.tenant_id and l.ticket_id = ${t}.id
          and l.voided_at is null and l.deleted_at is null and l.paid is not true))`;

export type OpenSale = {
  id: string; order_no: string | null; name: string | null; table_name: string | null; created_at: Date; branch: string; by: string | null;
  amount: string; lines: { name: string; qty: number }[] | null; hidden: boolean;
};

// $1 tenant, $2 the branch or null. The amount is the unpaid items as they
// stand, before any discount or service charge, as the day's page counts it.
const SQL = `
  select t.id, t.order_no, t.name, tb.name as table_name, t.created_at, s.name as branch, e.name as by,
         not ${listed("t")} as hidden,
         (select coalesce(sum(line_amount(l.unit_price, l.qty)
                   + coalesce((select sum(m.price) from ticket_line_modifiers m where m.tenant_id = l.tenant_id and m.line_id = l.id and m.deleted_at is null), 0)), 0)
            from ticket_lines l
           where l.tenant_id = t.tenant_id and l.ticket_id = t.id and l.voided_at is null and l.deleted_at is null and l.paid is not true) as amount,
         (select json_agg(json_build_object('name', l.name_snapshot, 'qty', l.qty) order by l.created_at, l.id)
            from ticket_lines l
           where l.tenant_id = t.tenant_id and l.ticket_id = t.id and l.voided_at is null and l.deleted_at is null and l.paid is not true) as lines
    from tickets t
    join stores s on s.tenant_id = t.tenant_id and s.id = t.store_id
    left join tables tb on tb.tenant_id = t.tenant_id and tb.id = t.table_id
    left join employees e on e.tenant_id = t.tenant_id and e.id = t.opened_by
   where t.tenant_id = $1 and ($2::uuid is null or t.store_id = $2::uuid) and ${waiting("t")}
   order by t.created_at limit 200`;

export async function openSales(c: PoolClient, tenantId: string, store: string | null): Promise<OpenSale[]> {
  return (await c.query(SQL, [tenantId, store])).rows as OpenSale[];
}
