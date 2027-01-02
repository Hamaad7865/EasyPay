import { FLAGGED } from "@/lib/gift-receipts";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import type { NavCount } from "../nav";

// The numbers beside the pages in the menu: how many rows each list page
// shows, counted the way the page itself selects them, so the badge and the
// page never disagree. The menu asks for them once the page is drawn (and
// again on arriving on another page, and after a save), so no page waits for them. Two pages do not list
// everything they hold, and count what there is to act on instead: Bookings
// the ones from today on (what it opens on), Receipts the ones a till flagged
// and nobody has signed off (only when there are any, and in red).

export const dynamic = "force-dynamic";

// $1 tenant
const SQL = `
  select (select count(*)::int from categories where tenant_id = $1 and deleted_at is null) as categories,
         (select count(*)::int from items where tenant_id = $1 and deleted_at is null) as items,
         (select count(*)::int from modifier_groups where tenant_id = $1 and deleted_at is null) as addons,
         (select count(*)::int from taxes where tenant_id = $1 and deleted_at is null) as taxes,
         (select count(*)::int from discounts where tenant_id = $1 and deleted_at is null) as discounts,
         (select count(*)::int from suppliers where tenant_id = $1 and deleted_at is null) as suppliers,
         -- a shop's slow movers (0110), at the shop's own threshold: what there is to act on
         (select case when branch_read() is null then count_slow_movers($1, coalesce((select (data->>'slowMoverDays')::int from pos_settings where tenant_id = $1 and deleted_at is null), 30)) else 0 end) as slow,
         (select count(*)::int from items i left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
           where i.tenant_id = $1 and i.deleted_at is null and (i.track_stock or coalesce(c.is_stock, false))) as stock,
         (select count(*)::int from purchase_orders where tenant_id = $1 and deleted_at is null and status in ('sent', 'part')) as orders_open,
         (select count(*)::int from stock_counts where tenant_id = $1 and deleted_at is null and status = 'open') as counts_open,
         -- between branches (0161): on its way to one of theirs, and asked of one of theirs
         (select count(*)::int from stock_transfers where tenant_id = $1 and deleted_at is null and status = 'sent' and branch_mine(to_store)) as coming,
         (select count(*)::int from stock_requests where tenant_id = $1 and deleted_at is null and status = 'open' and branch_mine(from_store)) as asked,
         (select count(*)::int from tables where tenant_id = $1 and deleted_at is null) as tables,
         (select count(*)::int from bookings bk join stores s on s.tenant_id = bk.tenant_id and s.id = bk.store_id
           where bk.tenant_id = $1 and bk.deleted_at is null
             and (bk.booked_for at time zone s.timezone)::date >= (now() at time zone s.timezone)::date) as bookings,
         (select count(*)::int from customers where tenant_id = $1 and deleted_at is null) as customers,
         (select count(*)::int from printers where tenant_id = $1 and deleted_at is null) as printers,
         (select count(*)::int from employees where tenant_id = $1 and deleted_at is null and staff_mine(id)) as staff,
         (select count(*)::int from roles where tenant_id = $1 and deleted_at is null) as roles,
         -- invoices still owed (0159), and of them the ones past their due day
         (select count(*)::int from invoices where tenant_id = $1 and deleted_at is null and status = 'issued' and total > paid) as inv_owed,
         (select count(*)::int from invoices where tenant_id = $1 and deleted_at is null and status = 'issued' and total > paid
             and invoice_due(issued_on, terms, due_on) < invoice_today(tenant_id, store_id)) as inv_late,
         -- flagged = still open: no recorded reason yet, or a reason not resolved (as the dashboard counts them)
         (select count(*)::int from receipts r
           where r.deleted_at is null and r.tenant_id = $1 and ${FLAGGED}
             and (not exists (select 1 from receipt_reviews v
                               where v.tenant_id = r.tenant_id and v.receipt_id = r.id and v.deleted_at is null)
               or exists (select 1 from receipt_reviews v
                           where v.tenant_id = r.tenant_id and v.receipt_id = r.id and v.deleted_at is null
                             and v.resolved_at is null))) as flagged`;

export async function GET() {
  const ctx = await tenantContext();
  const r = await readTenant(ctx, async (c) => (await c.query(SQL, [ctx.tenantId])).rows[0] as Record<string, number>);
  const counts: Record<string, NavCount> = {};
  const put = (href: string, n: number, one: string, many: string) => {
    counts[href] = { n, say: `${n} ${n === 1 ? one : many}` };
  };
  const shop = ctx.mode === "retail";
  put("/backoffice/categories", r.categories, "category", "categories");
  put("/backoffice/items", r.items, shop ? "product" : "item", shop ? "products" : "items");
  put("/backoffice/addons", r.addons, "add-on group", "add-on groups");
  put("/backoffice/taxes", r.taxes, "tax", "taxes");
  put("/backoffice/discounts", r.discounts, "discount", "discounts");
  put("/backoffice/suppliers", r.suppliers, "supplier", "suppliers");
  if (r.slow > 0) put("/backoffice/promotions", r.slow, "slow mover", "slow movers");
  put("/backoffice/stock", r.stock, shop ? "product counted" : "item counted", shop ? "products counted" : "items counted");
  // what there is to act on: the orders that are on their way
  if (r.orders_open > 0) put("/backoffice/purchase-orders", r.orders_open, "order on its way", "orders on their way");
  // and the counts still being counted
  if (r.counts_open > 0) put("/backoffice/stock-counts", r.counts_open, "count being counted", "counts being counted");
  if (r.coming + r.asked > 0)
    counts["/backoffice/transfers"] = { n: r.coming + r.asked, say: [r.coming > 0 ? `${r.coming} on the way, to receive` : "", r.asked > 0 ? `${r.asked} asked for, to answer` : ""].filter(Boolean).join(", ") };
  put("/backoffice/tables", r.tables, "table", "tables");
  // a page of the premium tier: no number for a restaurant that does not have it
  if (ctx.premium) put("/backoffice/bookings", r.bookings, "booking from today on", "bookings from today on");
  put("/backoffice/customers", r.customers, "customer", "customers");
  put("/backoffice/printers", r.printers, "printer", "printers");
  put("/backoffice/staff", r.staff, "member of staff", "members of staff");
  put("/backoffice/roles", r.roles, "role", "roles");
  // what there is to act on: invoices not paid yet, in red while one is overdue
  if (r.inv_late > 0) counts["/backoffice/invoices"] = { n: r.inv_owed, say: `${r.inv_owed} not paid, ${r.inv_late} of them overdue`, tone: "red" };
  else if (r.inv_owed > 0) put("/backoffice/invoices", r.inv_owed, "invoice not paid yet", "invoices not paid yet");
  if (r.flagged > 0) counts["/backoffice/receipts"] = { n: r.flagged, say: `${r.flagged} ${r.flagged === 1 ? "receipt" : "receipts"} to review`, tone: "red" };
  return Response.json({ counts }, { headers: { "cache-control": "no-store" } });
}
