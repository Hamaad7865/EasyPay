import { UUID } from "@/lib/action";
import { isDay } from "@/lib/day";
import { MOVE_LABEL } from "@/lib/stock";

// The movements of a shop's stock, as the Movements page and its CSV both
// read them: one question, so the file holds what the page showed. At the
// branch picked, or at every branch (multi-branch); a movement written before
// stock had branches belongs to the first.

export type MoveFilters = { item: string | null; variant: string | null; reason: string | null; who: string | null; from: string | null; to: string | null };

// What the address asks for, with anything that is not what it should be left out.
export function moveFilters(get: (k: string) => string): MoveFilters {
  const id = (k: string) => (UUID.test(get(k)) ? get(k) : null);
  const day = (k: string) => (isDay(get(k)) ? get(k) : null);
  const reason = get("reason");
  return { item: id("item"), variant: id("variant"), reason: Object.hasOwn(MOVE_LABEL, reason) ? reason : null, who: id("who"), from: day("from"), to: day("to") };
}

// The same filters, as the end of an address.
export function moveQuery(f: MoveFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? "?" + s : "";
}

// What a movement came from, for the Document column: the kind of document, its id, its number, and where its page is
// (a delivery's page is its order's, and a delivery nobody ordered has none).
export type DocKind = "receipt" | "invoice" | "transfer" | "delivery" | "count";
export type Move = {
  id: string; at: string; item: string; variant: string | null; qty: number; reason: string; after: number;
  unit_cost: string | null; who: string | null; note: string | null; branch: string;
  doc_kind: DocKind | null; doc_id: string | null; doc_no: string | null; doc_page: string | null;
};

// Where a document's page is, as the Document link goes there; null when there is none.
export function docHref(m: Pick<Move, "doc_kind" | "doc_id" | "doc_page">): string | null {
  if (!m.doc_kind || !m.doc_id) return null;
  switch (m.doc_kind) {
    case "receipt": return "/backoffice/receipts?r=" + m.doc_id;
    case "invoice": return "/backoffice/invoices/" + m.doc_id;
    case "transfer": return "/backoffice/transfers/" + m.doc_id;
    case "count": return "/backoffice/stock-counts/" + m.doc_id;
    case "delivery": return m.doc_page ? "/backoffice/purchase-orders/" + m.doc_page : null;
  }
}

// $1 tenant, $2 product, $3 variant, $4 reason, $5 person, $6 from, $7 to (days in the shop's time zone), $8 how many,
// $9 the branch or null
//
// "after" is what the branch held of that product (that variant) right after the movement: what it holds now, less
// everything that came after it. The sum runs over the line's whole history, so the product, variant and branch
// filters are inside it (they never split a line) and the reason, person and day filters are outside it (they would).
// Nothing is stored: a movement written years ago has its figure as soon as this is asked.
export const MOVES_SQL = `
  with mv as (
    select m.id, m.created_at, m.item_id, m.variant_id, m.qty, m.reason, m.unit_cost, m.employee_id, m.note,
           m.ref_type, m.ref_id, m.receipt_id, s.id as sid, s.name as branch, s.timezone as tz,
           coalesce(l.qty, 0) - coalesce(sum(m.qty) over (
             partition by s.id, m.item_id, m.variant_id order by m.created_at desc, m.id desc
             rows between unbounded preceding and 1 preceding), 0) as after
      from stock_movements m
      join stores s on s.tenant_id = m.tenant_id and s.id = coalesce(m.store_id, first_store($1))
      left join stock_levels l on l.tenant_id = m.tenant_id and l.store_id = s.id and l.item_id = m.item_id
                              and l.variant_id is not distinct from m.variant_id
     where m.tenant_id = $1 and m.deleted_at is null and ($9::uuid is null or s.id = $9::uuid)
       and ($2::uuid is null or m.item_id = $2::uuid)
       and ($3::uuid is null or m.variant_id = $3::uuid)
  )
  select m.id, m.created_at as at, i.name as item, v.name as variant, m.qty, m.reason, m.after::int as after, m.unit_cost, e.name as who, m.note,
         m.branch,
         case when m.ref_type = 'receipt' and r.id is not null then 'receipt'
              when m.ref_type = 'invoice' and n.id is not null then 'invoice'
              when m.ref_type in ('transfer', 'transfer_back', 'transfer_short') and t.id is not null then 'transfer'
              when m.ref_type = 'delivery' and d.id is not null then 'delivery'
              when m.ref_type = 'count' and k.id is not null then 'count' end as doc_kind,
         coalesce(r.id, n.id, t.id, d.id, k.id) as doc_id,
         coalesce(r.number, n.number, t.number, d.number, k.number) as doc_no,
         d.order_id as doc_page
    from mv m
    join items i on i.tenant_id = $1 and i.id = m.item_id
    left join item_variants v on v.tenant_id = $1 and v.id = m.variant_id
    left join employees e on e.tenant_id = $1 and e.id = m.employee_id
    left join receipts r on r.tenant_id = $1 and r.id = m.receipt_id and m.ref_type = 'receipt'
    left join invoices n on n.tenant_id = $1 and n.id = m.ref_id and m.ref_type = 'invoice'
    left join stock_transfers t on t.tenant_id = $1 and t.id = m.ref_id and m.ref_type in ('transfer', 'transfer_back', 'transfer_short')
    left join deliveries d on d.tenant_id = $1 and d.id = m.ref_id and m.ref_type = 'delivery'
    left join stock_counts k on k.tenant_id = $1 and k.id = m.ref_id and m.ref_type = 'count'
   where ($4::text is null or m.reason = $4::text)
     and ($5::uuid is null or m.employee_id = $5::uuid)
     and ($6::date is null or (m.created_at at time zone m.tz)::date >= $6::date)
     and ($7::date is null or (m.created_at at time zone m.tz)::date <= $7::date)
   order by m.created_at desc, m.id desc
   limit $8`;

export const moveParams = (tenantId: string, f: MoveFilters, limit: number, store: string | null = null) => [tenantId, f.item, f.variant, f.reason, f.who, f.from, f.to, limit, store];
