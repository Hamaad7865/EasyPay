import { FLAGGED } from "@/lib/gift-receipts";
import Link from "next/link";
import type { PoolClient } from "pg";
import { ArrowRight, ArrowUpRight, Boxes, CalendarClock, Check, ClipboardList, type LucideIcon, Percent, Plus, ReceiptText, ShoppingBag, Sparkles, Timer, UtensilsCrossed } from "lucide-react";
import { tenantContext } from "@/lib/tenant";
import { readTenant } from "@/lib/db";
import { isDay } from "@/lib/day";
import { fmtRs } from "@/lib/money";
import { clock, fmtQty, RECEIPTS, TILLS, tills, today } from "@/lib/report";
import { type Till, tillName, tillOf, withTill } from "@/lib/tills";
import { lineOffSql } from "@/lib/stock-reports";
import { listed } from "@/lib/open-sales";
import { AreaChart, BarChart, DonutChart } from "./eu/charts";
import { StatCard, type Stat } from "./eu/stat";
import { RangePicker, Stretch } from "./eu/range";
import { Card } from "./ui";
import { BranchPicker } from "./branch-picker";
import { TillPicker } from "./till-picker";
import { type Branch, branches, pickedOf, wanted } from "@/lib/branch";

// ---- dates: plain calendar days (YYYY-MM-DD), never a JS local time ----
const parse = (s: string) => new Date(s + "T00:00:00Z");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => {
  const d = parse(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
};
const span = (from: string, to: string) => Math.round((parse(to).getTime() - parse(from).getTime()) / 86400000) + 1;
const long = (s: string) =>
  parse(s).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" }).replace(",", "");
const short = (s: string) => parse(s).toLocaleDateString("en-US", { month: "short", day: "2-digit", timeZone: "UTC" });
const named = (s: string) => parse(s).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const weekday = (s: string) => parse(s).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
const fullDate = (s: string) =>
  parse(s).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).replace(",", "");

function presets(today: string) {
  const first = today.slice(0, 8) + "01";
  const lastOfMonth = (firstDay: string) => {
    const d = parse(firstDay);
    d.setUTCMonth(d.getUTCMonth() + 1, 0);
    return iso(d);
  };
  const prevFirst = iso(new Date(Date.UTC(parse(first).getUTCFullYear(), parse(first).getUTCMonth() - 1, 1)));
  return [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: addDays(today, -1), to: addDays(today, -1) },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "Last 30 days", from: addDays(today, -29), to: today },
    { label: "This month", from: first, to: lastOfMonth(first) },
    { label: "Last month", from: prevFirst, to: lastOfMonth(prevFirst) },
  ];
}

// ---- right now: what is true this minute, whatever days are picked below ----
//
//   - an open order is one a tablet has not closed, with something on it still
//     to pay or a table it is holding. An order opened and left empty is not
//     counted: nobody is waiting on it;
//   - what is on the open orders is their items at menu prices, as the lines
//     stand: before any service charge or discount, which the till works out
//     when the bill is asked for;
//   - today's sales are compared with the same weekday last week up to the
//     same time on the clock, so a half-finished day is set against half a
//     day and not against a whole one;
//   - the money is for those who may see reports. Everyone else gets the
//     counts;
//   - with a branch picked (lib/branch.ts), that branch's alone; with All
//     branches, the account's, and each branch's part in by_branch;
//   - with a till picked (lib/tills.ts), today's sales and the day open are
//     that till's. An open order is on every tablet of the branch and not on
//     one till, and what is low or booked is the branch's: those stay as they are.
// $1 tenant, $2 the employee looking, $3 the branch or null, $4 the till or null.
const NOW = `
  with clk as (
    select z.tz, (now() at time zone z.tz)::date as today, (now() at time zone z.tz)::time as nowt,
           coalesce(has_perm($2, 'reports.view'), false) as can
      from (select coalesce((select s.timezone from stores s where s.tenant_id = $1 and s.deleted_at is null order by s.created_at limit 1),
                            'Indian/Mauritius') as tz) z
  ),
  ot as (
    select t.id, t.created_at, t.table_id, t.store_id,
           (select count(*) from ticket_lines l
             where l.tenant_id = t.tenant_id and l.ticket_id = t.id and l.voided_at is null and l.deleted_at is null and l.paid is not true) as live,
           (select coalesce(sum(line_amount(l.unit_price, l.qty)
                     + coalesce((select sum(m.price) from ticket_line_modifiers m
                                  where m.tenant_id = l.tenant_id and m.line_id = l.id and m.deleted_at is null), 0)), 0)
              from ticket_lines l
             where l.tenant_id = t.tenant_id and l.ticket_id = t.id and l.voided_at is null and l.deleted_at is null and l.paid is not true) as amount
      from tickets t
     where t.tenant_id = $1 and t.status = 'open' and t.deleted_at is null
       and ($3::uuid is null or t.store_id = $3::uuid)
       and ${listed("t")}
  ),
  oo as (select * from ot where live > 0 or table_id is not null),
  -- where the head says it is: the branch picked, or the account's only branch
  wh as (
    select s.name, s.address from stores s
     where s.tenant_id = $1 and s.deleted_at is null
       and (s.id = $3::uuid or ($3::uuid is null and (select count(*) from stores z where z.tenant_id = $1 and z.deleted_at is null) = 1))
     order by s.created_at limit 1
  ),
  rv as (
    select v.id, v.type, v.ticket_id, v.signed_total, v.store_id,
           coalesce(v.device_time, v.created_at) at time zone s.timezone as lt
      from receipt_revenue v
      join stores s on s.tenant_id = v.tenant_id and s.id = v.store_id
     cross join clk
     where clk.can and v.tenant_id = $1 and v.counts_as_sale
       and coalesce(v.device_time, v.created_at) > now() - interval '9 days'
       and ($3::uuid is null or v.store_id = $3::uuid)
       and ($4::uuid is null or v.device_id = $4::uuid)
  ),
  bk as (
    select b.name, b.size, b.status, b.booked_for, to_char(b.booked_for at time zone clk.tz, 'HH24:MI') as clock
      from bookings b cross join clk
     where b.tenant_id = $1 and b.deleted_at is null and b.status in ('pending', 'confirmed', 'seated')
       and ($3::uuid is null or b.store_id = $3::uuid)
       and (b.booked_for at time zone clk.tz)::date = clk.today
  ),
  -- the bookings still to come, today or later: the next few are listed, and
  -- those nobody has confirmed yet are something to look at
  up as (
    select b.name, b.size, b.status, b.booked_for, b.area, tb.name as tbl,
           to_char(b.booked_for at time zone clk.tz, 'HH24:MI') as clock,
           (b.booked_for at time zone clk.tz)::date as day
      from bookings b cross join clk
      left join tables tb on tb.tenant_id = b.tenant_id and tb.id = b.table_id and tb.deleted_at is null
     where b.tenant_id = $1 and b.deleted_at is null and b.status in ('pending', 'confirmed')
       and ($3::uuid is null or b.store_id = $3::uuid)
       and b.booked_for > now() - interval '15 minutes'
  ),
  -- what is low, branch by branch (multi-branch): with one branch the item's total, as ever; with several, each
  -- branch's own level, the picked one's or every one's, named by its branch with All branches
  lw as (
    select i.name || case when $3::uuid is null and nb.n > 1 then ' at ' || s.name else '' end as name,
           case when nb.n = 1 then stock_seen(i.tenant_id, i.id, i.stock_qty)
                else coalesce((select sum(l.qty) from stock_levels l where l.tenant_id = i.tenant_id and l.item_id = i.id and l.store_id = s.id), 0) end as q
      from items i left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
      join stores s on s.tenant_id = i.tenant_id and s.deleted_at is null and ($3::uuid is null or s.id = $3::uuid)
      cross join (select count(*) as n from stores z where z.tenant_id = $1 and z.deleted_at is null) nb
     where i.tenant_id = $1 and i.deleted_at is null and (i.track_stock or coalesce(c.is_stock, false))
  ),
  st as (
    select i.name, i.is_available, stock_seen(i.tenant_id, i.id, i.stock_qty) as q, (i.track_stock or coalesce(c.is_stock, false)) as tracked,
           exists (select 1 from item_taxes it where it.tenant_id = i.tenant_id and it.item_id = i.id and it.deleted_at is null) as taxed
      from items i left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
     where i.tenant_id = $1 and i.deleted_at is null
  )
  select clk.today::text as today, clk.tz, extract(hour from clk.nowt)::int as hour, clk.can,
         -- the branch picked, or the only one: All branches of several names none
         (select s.name from wh s) as store,
         (select s.address from wh s) as address,
         coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name, 'address', s.address, 'phone', s.phone) order by s.created_at, s.id)
                    from stores s where s.tenant_id = $1 and s.deleted_at is null), '[]'::json) as stores,
         ${TILLS} as tills,
         case when $3::uuid is null and $4::uuid is null then
           (select json_agg(json_build_object('name', s.name,
                   'today', (select coalesce(sum(signed_total), 0)::float8 from rv where rv.store_id = s.id and lt::date = clk.today),
                   'open', (select count(*)::int from oo where oo.store_id = s.id)) order by s.created_at, s.id)
              from stores s where s.tenant_id = $1 and s.deleted_at is null) end as by_branch,
         (select e.name from employees e where e.tenant_id = $1 and e.id = $2) as me,
         -- flagged = still open: no recorded reason yet, or a reason not resolved
         (select count(*)::int from receipts r
           where r.deleted_at is null and r.tenant_id = $1 and ${FLAGGED}
             and ($3::uuid is null or r.store_id = $3::uuid)
             and (not exists (select 1 from receipt_reviews v
                               where v.tenant_id = r.tenant_id and v.receipt_id = r.id and v.deleted_at is null)
               or exists (select 1 from receipt_reviews v
                           where v.tenant_id = r.tenant_id and v.receipt_id = r.id and v.deleted_at is null
                             and v.resolved_at is null))) as flagged,
         (select count(*)::int from oo) as open_n,
         (select count(*)::int from oo where table_id is not null) as open_tables,
         case when clk.can then (select coalesce(sum(amount), 0)::float8 from oo) end as open_amount,
         (select (extract(epoch from now() - min(created_at)) / 60)::int from oo) as open_oldest,
         (select count(*)::int from tables tb where tb.tenant_id = $1 and tb.deleted_at is null and ($3::uuid is null or tb.store_id = $3::uuid)) as tables,
         (select count(*)::int from bk) as book_n,
         (select coalesce(sum(size), 0)::int from bk) as book_guests,
         (select json_build_object('name', name, 'clock', clock, 'size', size) from bk
           where status <> 'seated' and booked_for > now() - interval '15 minutes' order by booked_for limit 1) as book_next,
         (select count(*)::int from st where not is_available) as sold_out,
         (select json_agg(x.name) from (select name from st where not is_available order by name limit 3) x) as sold_out_names,
         (select count(*)::int from st where tracked) as tracked,
         (select count(*)::int from lw where q <= 5000) as low,
         (select json_agg(x.name) from (select name from lw where q <= 5000 order by q, name limit 3) x) as low_names,
         (select count(*)::int from st where not taxed) as no_tax,
         (select json_agg(x.name) from (select name from st where not taxed order by name limit 3) x) as no_tax_names,
         (select count(*)::int from up) as up_n,
         (select count(*)::int from up where status = 'pending') as up_pending,
         (select json_build_object('name', name, 'clock', clock, 'day', day::text, 'size', size) from up
           where status = 'pending' order by booked_for limit 1) as up_first,
         (select json_agg(x) from (select name, size, status, clock, day::text as day, tbl, area, booked_for as at
                                     from up order by booked_for limit 5) x) as up_list,
         (select json_build_object('since', sh.opened_at, 'by', e.name)
            from shifts sh left join employees e on e.tenant_id = sh.tenant_id and e.id = sh.opened_by
           where sh.tenant_id = $1 and sh.deleted_at is null and sh.closed_at is null and ($3::uuid is null or sh.store_id = $3::uuid)
             and ($4::uuid is null or sh.device_id = $4::uuid)
           order by sh.opened_at limit 1) as shift,
         -- a day is open on a till from its opening count to its closing count; with two tills there can be two
         (select count(*)::int from shifts sh where sh.tenant_id = $1 and sh.deleted_at is null and sh.closed_at is null
            and ($3::uuid is null or sh.store_id = $3::uuid) and ($4::uuid is null or sh.device_id = $4::uuid)) as days_open,
         (select coalesce(sum(signed_total), 0)::float8 from rv where lt::date = clk.today) as today_total,
         (select count(distinct ticket_id)::int from rv where lt::date = clk.today and type = 'sale') as today_orders,
         (select coalesce(sum(case when rv.type = 'refund' then -rl.qty else rl.qty end), 0)::int
            from rv join receipt_lines rl on rl.tenant_id = $1 and rl.receipt_id = rv.id where rv.lt::date = clk.today) as today_items,
         (select coalesce(sum(signed_total), 0)::float8 from rv where lt::date = clk.today - 7 and lt::time <= clk.nowt) as week_ago
    from clk`;

type Now = {
  today: string; tz: string; hour: number; can: boolean; store: string | null; address: string | null; me: string | null; flagged: number;
  stores: Branch[]; tills: Till[]; by_branch: { name: string; today: number; open: number }[] | null;
  open_n: number; open_tables: number; open_amount: number | null; open_oldest: number | null; tables: number;
  book_n: number; book_guests: number; book_next: { name: string; clock: string; size: number } | null;
  sold_out: number; sold_out_names: string[] | null; tracked: number; low: number; low_names: string[] | null;
  no_tax: number; no_tax_names: string[] | null;
  up_n: number; up_pending: number; up_first: { name: string; clock: string; day: string; size: number } | null;
  up_list: { name: string; size: number; status: string; clock: string; day: string; tbl: string | null; area: string | null; at: string }[] | null;
  shift: { since: string; by: string | null } | null; days_open: number;
  today_total: number; today_orders: number; today_items: number; week_ago: number;
};

// ---- the days picked ----
//
// Every figure starts from the same receipts the reports start from, so the
// gross here is the Sales summary's total and the top sellers are the top of
// Item sales for the same days:
//   - a receipt that counts as a sale (a double payment for goods already
//     sold is money to give back, not a sale);
//   - a refund subtracts;
//   - the day is the day on the till's clock when the receipt was issued, in
//     the store's time zone.
type Split = { name: string | null; n: number; amount: number };
// a day of the days picked: what it took, its VAT, its sales paid and its refunds (the tiles' small curves)
type Day = { day: string; gross: number; tax: number; n: number; refunds: number };
type Range = {
  gross: number; tax: number; discounts: number; refunds: number; accounts: number; covers: number; seated: number; days: Day[];
  top: { name: string; cat: string | null; qty: number; amount: number }[];
  cats: { name: string; qty: number; amount: number }[];
  payments: Split[]; dining: Split[]; staff: Split[];
  hours: { hour: number; n: number; amount: number }[];
};

async function loadRange(c: PoolClient, tenantId: string, from: string, to: string, full: boolean, shop: boolean, store: string | null, till: string | null): Promise<Range> {
  // the days before are only compared in total, so their breakdowns are left out
  const part = (sql: string) => (full ? `(select json_agg(t) from (${sql}) t)` : "null::json");
  const row = (
    await c.query(
      `with r as (${RECEIPTS}),
       il as (
         select r.sign, rl.name_snapshot as name, coalesce(k.name, 'No category') as cat, rl.qty,
                line_amount(rl.unit_price, rl.qty) + coalesce((select sum(m.price) from receipt_line_modifiers m
                   where m.tenant_id = $1 and m.receipt_line_id = rl.id), 0) as amount
           from r join receipt_lines rl on rl.tenant_id = $1 and rl.receipt_id = r.id
           left join ticket_lines tl on tl.tenant_id = $1 and tl.id = rl.ticket_line_id
           left join items i on i.tenant_id = $1 and i.id = tl.item_id
           left join categories k on k.tenant_id = $1 and k.id = i.category_id
       )
       select (select json_build_object(
                 'gross', coalesce(sum(signed_total), 0), 'tax', coalesce(sum(sign * tax_total), 0),
                 -- a shop's till also takes money off single lines: the receipt's own discount does not hold that
                 'discounts', coalesce(sum(sign * (discount_total + ${lineOffSql(shop, "r", "discount")})), 0),
                 'refunds', coalesce(sum(total) filter (where type = 'refund'), 0),
                 -- what the orders that say how many guests they were came to
                 'seated', coalesce(sum(signed_total) filter (where covers > 0), 0),
                 -- an account is an order: a bill split into three receipts is one account
                 'accounts', count(distinct ticket_id) filter (where type = 'sale')) from r) as totals,
              (select coalesce(sum(z.covers), 0)::int
                 from (select distinct on (ticket_id) ticket_id, covers from r where type = 'sale' and ticket_id is not null) z) as covers,
              (select json_agg(json_build_object('day', d::date::text, 'gross', coalesce(x.gross, 0), 'tax', coalesce(x.tax, 0),
                                                 'n', coalesce(x.n, 0), 'refunds', coalesce(x.refunds, 0)) order by d)
                 from generate_series($2::date, $3::date, interval '1 day') d
                 left join (select day, sum(signed_total) as gross, sum(sign * tax_total) as tax,
                                   count(distinct ticket_id) filter (where type = 'sale') as n,
                                   coalesce(sum(total) filter (where type = 'refund'), 0) as refunds
                              from r group by day) x on x.day = d::date) as days,
              ${part(`select name, max(cat) as cat, sum(sign * qty)::int as qty, sum(sign * amount)::bigint as amount
                        from il group by name order by 4 desc, 1 limit 5`)} as top,
              ${part(`select cat as name, sum(sign * qty)::int as qty, sum(sign * amount)::bigint as amount
                        from il group by cat order by 3 desc, 1 limit 5`)} as cats,
              ${part(`select pt.name, count(*)::int as n, sum(r.sign * p.amount)::bigint as amount
                        from r join receipt_payments_effective p on p.tenant_id = $1 and p.receipt_id = r.id
                        left join payment_types pt on pt.tenant_id = $1 and pt.id = p.payment_type_id
                       -- the built-in kinds hold no money taken: returned goods, a credit note, a deposit, a sale on account (0114)
                       where coalesce(pt.kind, '') not in ('exchange', 'credit_note', 'deposit', 'account')
                       group by pt.name order by 3 desc`)} as payments,
              ${part(`select o.name, count(*)::int as n, sum(r.signed_total)::bigint as amount
                        from r left join dining_options o on o.tenant_id = $1 and o.id = r.dining_option_id
                       group by o.name order by 3 desc`)} as dining,
              ${part(`select e.name, count(*)::int as n, sum(r.signed_total)::bigint as amount
                        from r left join employees e on e.tenant_id = $1 and e.id = r.employee_id
                       group by e.name order by 3 desc limit 6`)} as staff,
              ${part(`select extract(hour from (r.at at time zone r.timezone))::int as hour,
                             count(*) filter (where type = 'sale')::int as n, sum(signed_total)::bigint as amount
                        from r group by 1 order by 1`)} as hours`,
      [tenantId, from, to, null, null, "all", store, till],
    )
  ).rows[0];
  const t = row.totals as Record<string, number>;
  const list = <T extends { amount: number }>(v: T[] | null): T[] => (v ?? []).map((x) => ({ ...x, amount: Number(x.amount) }));
  return {
    gross: Number(t.gross), tax: Number(t.tax), discounts: Number(t.discounts), refunds: Number(t.refunds), accounts: Number(t.accounts),
    covers: Number(row.covers), seated: Number(t.seated),
    days: ((row.days ?? []) as Day[]).map((d) => ({ day: d.day, gross: Number(d.gross), tax: Number(d.tax), n: Number(d.n), refunds: Number(d.refunds) })),
    top: list(row.top), cats: list(row.cats), payments: list(row.payments), dining: list(row.dining), staff: list(row.staff), hours: list(row.hours),
  };
}

type Recent = { number: string; type: string; total: number; at: string; tbl: string | null; order_no: string | null; order_name: string | null; staff: string | null; paid_by: string | null };

const RECENT = `
  select v.number, v.type, v.signed_total::float8 as total, coalesce(v.device_time, v.created_at) as at,
         tb.name as tbl, t.order_no, t.name as order_name, e.name as staff,
         (select string_agg(distinct pt.name, ', ') from receipt_payments_effective p
            left join payment_types pt on pt.tenant_id = p.tenant_id and pt.id = p.payment_type_id
           where p.tenant_id = v.tenant_id and p.receipt_id = v.id) as paid_by
    from receipt_revenue v
    left join tickets t on t.tenant_id = v.tenant_id and t.id = v.ticket_id
    left join tables tb on tb.tenant_id = v.tenant_id and tb.id = t.table_id
    left join employees e on e.tenant_id = v.tenant_id and e.id = v.employee_id
   where v.tenant_id = $1 and v.counts_as_sale and ($2::uuid is null or v.store_id = $2::uuid)
     and ($3::uuid is null or v.device_id = $3::uuid)
   order by coalesce(v.device_time, v.created_at) desc limit 6`;

function change(now: number, before: number) {
  if (before === 0) return now === 0 ? null : { text: "new", up: now > 0 };
  const pct = Math.round(((now - before) / Math.abs(before)) * 100);
  return { text: (pct > 0 ? "+" : "") + pct + "%", up: pct >= 0 };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// kept on one line: the spaces inside are non-breaking
const age = (min: number) =>
  (min < 60 ? `${min} min` : min < 2880 ? `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min` : `${Math.floor(min / 1440)} days`).replace(/ /g, " ");
const greeting = (hour: number) => (hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");

// Something that needs a look: what it is, how much of it, and the page where it is put right.
type Need = { tone: "red" | "amber" | "plain"; icon: LucideIcon; title: string; text: string; chip: string; go: string; href: string };

// A few names and how many more there are: "Piña colada, Poisson grillé and 2 more".
const some = (list: string[] | null, n: number) => {
  const l = list ?? [];
  return l.join(", ") + (n > l.length ? ` and ${n - l.length} more` : "");
};
// A booking's day as someone would say it, and how far off it is.
const dayName = (day: string, today: string) => {
  const d = span(today, day) - 1;
  return d === 0 ? "Today" : d === 1 ? "Tomorrow" : parse(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");
};
const away = (at: string, day: string, today: string) => {
  const d = span(today, day) - 1;
  if (d >= 1) return d === 1 ? "" : `in ${d} days`;
  const min = Math.round((new Date(at).getTime() - Date.now()) / 60000);
  return min <= 0 ? "now" : min < 60 ? `in ${min} min` : `in ${Math.round(min / 60)} h`;
};

// One line of "Right now": a sign, what it counts, and the count.
function NowRow({ icon: Icon, label, hint, href, children }: { icon: LucideIcon; label: string; hint: string; href?: string; children: React.ReactNode }) {
  const body = (
    <>
      <span className="ico">
        <Icon aria-hidden="true" strokeWidth={1.9} />
      </span>
      <span className="now-text">
        <b>{label}</b>
        <span title={hint}>{hint}</span>
      </span>
      {children}
    </>
  );
  return href ? (
    <Link href={href} className="now-row">
      {body}
    </Link>
  ) : (
    <div className="now-row">{body}</div>
  );
}

const More = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Link href={href} className="card-link">
    {children}
    <ArrowUpRight aria-hidden="true" />
  </Link>
);

// A short list with a bar for each row's share of the whole.
function Shares({ rows, total, none, count }: { rows: Split[]; total: number; none: string; count?: boolean }) {
  if (rows.length === 0) return <p className="dash-empty">Nothing sold in these days.</p>;
  return (
    <ul className="rank">
      {rows.map((r, i) => {
        const share = total > 0 ? Math.max(0, Math.min(100, (r.amount / total) * 100)) : 0;
        return (
          <li key={i}>
            <div className="rank-row">
              <b>{r.name ?? <span className="muted">{none}</span>}</b>
              <strong>{fmtRs(r.amount)}</strong>
            </div>
            <span className="bar">
              <i style={{ width: `${share}%` }} />
            </span>
            <small>
              {count === false ? "" : `${plural(r.n, "receipt", "receipts")} · `}
              {share.toFixed(0)}% of sales
            </small>
          </li>
        );
      })}
    </ul>
  );
}

// Each store's time zone as its last draw found it, so the next one knows the
// day there before it has asked.
const zones = new Map<string, string>();

export default async function BackofficeHome({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string; compare?: string; till?: string }>;
}) {
  const sp = await searchParams;
  const ctx = await tenantContext();
  const compare = sp.compare === "1";
  // The days asked for, given what day it is at the store.
  const picked = (day: string) => {
    const options = presets(day);
    // default: this month. A range that is malformed, backwards or longer
    // than a year falls back to it.
    let { from, to } = options.find((o) => o.label === "This month")!;
    if (isDay(sp.from) && isDay(sp.to) && sp.from <= sp.to && span(sp.from, sp.to) <= 366) {
      from = sp.from;
      to = sp.to;
    }
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(span(from, to) - 1));
    return { options, from, to, prevFrom, prevTo };
  };
  // the branch this browser picked: read against the account's branches only when there is one, so the page
  // with nothing picked still asks the database once
  const want = await wanted();
  const data = await readTenant(ctx, async (c) => {
    const br = want ? ((await pickedOf(await branches(c, ctx.tenantId)))?.id ?? null) : null;
    // and the till the address asks for, read against the account's in the same way: only when it asks for one
    const till = sp.till ? tillOf(sp, await tills(c, ctx.tenantId), br) : null;
    const range = (d: { from: string; to: string; prevFrom: string; prevTo: string }) =>
      Promise.all([
        loadRange(c, ctx.tenantId, d.from, d.to, true, ctx.mode === "retail", br, till),
        compare ? loadRange(c, ctx.tenantId, d.prevFrom, d.prevTo, false, ctx.mode === "retail", br, till) : null,
      ]);
    // Everything is asked for at once: one trip to the database and back for
    // the lot, instead of one each (see `pipeline` in lib/db.ts). The days
    // depend on what day it is at the store, which only the database's answer
    // says for sure, so they are worked out first from this server's clock.
    const guess = picked(today(zones.get(ctx.tenantId) ?? "Indian/Mauritius"));
    const [first, last, guessed] = await Promise.all([c.query(NOW, [ctx.tenantId, ctx.employeeId, br, till]), c.query(RECENT, [ctx.tenantId, br, till]), range(guess)]);
    const now = first.rows[0] as Now;
    zones.set(ctx.tenantId, now.tz);
    const d = picked(now.today);
    // the money is for those who may see reports: for anyone else what came back is dropped here
    if (!now.can) return { now, ...d, br, till, cur: null, prev: null, recent: [] as Recent[] };
    // Another day at the store than this server took it for (midnight has just
    // passed, or a store in another time zone seen for the first time), and
    // other days for it: those are asked for again.
    const [cur, prev] = d.from === guess.from && d.to === guess.to ? guessed : await range(d);
    return { now, ...d, br, till, cur, prev, recent: last.rows as Recent[] };
  });
  const { now, from, to, cur, prev, till } = data;
  // the till picked, in words after what is of it alone: "Sales today on Counter"
  const its = now.tills.find((t) => t.id === till);
  const on = its ? ` on ${tillName(its, now.tills)}` : "";
  const href = (f: string, t: string, cmp: boolean) => `/backoffice?from=${f}&to=${t}${cmp ? "&compare=1" : ""}${withTill(till)}`;
  const days = `from=${from}&to=${to}${withTill(till)}`;
  const at = clock(now.tz);

  // What needs a look, the most pressing first. Each is something this page
  // already knows, with the page where it is put right; when none of them is
  // true the pane says so.
  const needs: Need[] = [];
  if (now.flagged > 0)
    needs.push({
      tone: "red", icon: ReceiptText, chip: `${now.flagged} flagged`, go: "Review receipts", href: "/backoffice/receipts",
      title: `${plural(now.flagged, "receipt needs", "receipts need")} review`,
      text: "A till reported something that does not add up: a price that changed, a payment that was short or doubled.",
    });
  // bookings are a page of the premium tier: nothing about them for another plan
  if (ctx.premium && now.up_pending > 0)
    needs.push({
      tone: "amber", icon: CalendarClock, chip: "To confirm", go: "Open bookings", href: "/backoffice/bookings",
      title: `${plural(now.up_pending, "booking", "bookings")} to confirm`,
      text: now.up_first
        ? `${now.up_pending > 1 ? "The first is " : ""}${now.up_first.name}, ${plural(now.up_first.size, "guest", "guests")}, ${dayName(now.up_first.day, now.today).toLowerCase()} at ${now.up_first.clock}.`
        : "Nobody has confirmed them yet.",
    });
  if (now.no_tax > 0)
    needs.push({
      tone: "amber", icon: Percent, chip: "No tax", go: "Set the tax", href: "/backoffice/items?status=notax",
      title: `${plural(now.no_tax, ctx.mode === "retail" ? "product has" : "item has", ctx.mode === "retail" ? "products have" : "items have")} no tax set`,
      text: `${some(now.no_tax_names, now.no_tax)}. Pick the tax each one carries.`,
    });
  if (now.sold_out > 0)
    needs.push({
      tone: "plain", icon: ctx.mode === "retail" ? ShoppingBag : UtensilsCrossed, chip: "Off sale", go: "Open the list", href: "/backoffice/items?status=out",
      title: `${plural(now.sold_out, ctx.mode === "retail" ? "product is" : "item is", ctx.mode === "retail" ? "products are" : "items are")} sold out`,
      text: `${some(now.sold_out_names, now.sold_out)}. The tills grey them and will not sell them.`,
    });
  if (now.low > 0)
    needs.push({
      tone: "plain", icon: Boxes, chip: "Low stock", go: "Open stock", href: "/backoffice/stock?show=low",
      title: `${plural(now.low, ctx.mode === "retail" ? "product is" : "item is", ctx.mode === "retail" ? "products are" : "items are")} running low`,
      text: `${some(now.low_names, now.low)}: five or fewer left.`,
    });

  // the floor: a bead for each table, the ones with an order on them filled
  const inUse = Math.min(now.open_tables, now.tables);
  const coming = now.up_list ?? [];
  const rise = (i: number) => ({ "--i": i }) as React.CSSProperties;

  const head = (
    <>
      <header className="home-head rise">
        <div>
          <p className="home-where">
            {fullDate(now.today)}
            {now.store ? ` · ${now.store}` : ""}
            {now.address ? `, ${now.address}` : ""}
          </p>
          <h1>
            {greeting(now.hour)}
            {now.me ? `, ${now.me.trim().split(/\s+/)[0]}` : ""}
          </h1>
          <p className="home-status">
            {needs.length === 0
              ? "Nothing needs attention right now. Everything is on track."
              : `${needs.length} ${needs.length === 1 ? "thing needs" : "things need"} attention. Everything else is on track.`}
          </p>
        </div>
        <div className="home-side">
          {now.can && (
            <Link className="home-fig" href={`/backoffice/reports/sales?from=${now.today}&to=${now.today}${withTill(till)}`}>
              <small>Sales today{on}</small>
              <strong>
                {fmtRs(now.today_total)}
                {/* up is fresh; down is amber, not red: a slow weekday is something to know, not a fault */}
                {now.week_ago > 0 &&
                  (() => {
                    const d = change(now.today_total, now.week_ago);
                    return (
                      d && (
                        <em className={d.up ? "delta up" : "delta down"} title={`Against last ${weekday(now.today)} by this time`}>
                          {d.text} on last {weekday(now.today).slice(0, 3)}
                        </em>
                      )
                    );
                  })()}
              </strong>
              <span>
                {ctx.mode === "retail" ? `${plural(now.today_orders, "sale", "sales")} paid, ${fmtQty(now.today_items)} products` : `${plural(now.today_orders, "order", "orders")} paid, ${fmtQty(now.today_items)} items`}
              </span>
            </Link>
          )}
          <div className="home-fig">
            {/* without the right to see reports there is no amount: the count is the figure */}
            <small>{now.open_amount != null ? (ctx.mode === "retail" ? "On open sales" : "On open orders") : (ctx.mode === "retail" ? "Open sales" : "Open orders")}{its && ", every till"}</small>
            <strong>{now.open_amount != null ? fmtRs(now.open_amount) : now.open_n}</strong>
            <span>
              {now.open_n === 0
                ? "Nothing is waiting to be paid"
                : [now.open_amount != null ? plural(now.open_n, ctx.mode === "retail" ? "sale" : "order", ctx.mode === "retail" ? "sales" : "orders") : null, now.open_oldest != null ? `oldest ${age(now.open_oldest)}` : null]
                    .filter(Boolean)
                    .join(" · ") || "Waiting to be paid"}
            </span>
          </div>
          <div className="home-actions no-print">
            <BranchPicker all={now.stores} picked={data.br} />
            {/* the figures a till has are money: without the right to see them there is nothing to pick for */}
            {now.can && <TillPicker all={now.tills} branches={now.stores} store={data.br} picked={till} />}
            <Link href={till ? `/backoffice/reports/day-close?till=${till}` : "/backoffice/reports/day-close"} className="btn-quiet btn-lg">
              Day closing
            </Link>
            <Link href="/backoffice/items?edit=new" className="btn btn-lg">
              <Plus aria-hidden="true" />
              {ctx.mode === "retail" ? "Add product" : "Add item"}
            </Link>
          </div>
        </div>
      </header>

      {/* All branches, of an account with several: what each is doing now */}
      {now.by_branch && now.stores.length > 1 && (
        <Card title="By branch" flush>
          <table>
            <thead><tr><th>Branch</th>{now.can && <th className="num">Sales today</th>}<th className="num">{ctx.mode === "retail" ? "Open sales" : "Open orders"}</th></tr></thead>
            <tbody>
              {now.by_branch.map((b) => (
                <tr key={b.name}><td>{b.name}</td>{now.can && <td className="num strong">{fmtRs(b.today)}</td>}<td className="num">{b.open}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <div className="home-top">
        <section className="pane rise" style={rise(1)} data-tour="attention">
          <div className="pane-head">
            <div>
              <h2>
                <Sparkles aria-hidden="true" />
                Needs attention
                {needs.length > 0 && <span className="pane-count">{needs.length}</span>}
              </h2>
              <p>
                {ctx.mode === "retail"
                  ? "Across the catalog, the stock and every till. Most pressing first."
                  : "Across the menu, the stock, the bookings and every till. Most pressing first."}
              </p>
            </div>
          </div>
          <div className="pane-in">
            {needs.length === 0 ? (
              <div className="need-none">
                <span className="ico lime">
                  <Check aria-hidden="true" />
                </span>
                <div>
                  <b>Nothing needs attention</b>
                  <span>
                    {ctx.mode === "retail"
                      ? "No receipt to review, nothing out of stock or running low."
                      : "No receipt to review, no booking to confirm, nothing sold out or running low."}
                  </span>
                </div>
              </div>
            ) : (
              needs.map((n, i) => (
                <div key={n.href} className="need rise" style={rise(i + 2)}>
                  <span className={"ico " + n.tone}>
                    <n.icon aria-hidden="true" strokeWidth={1.9} />
                  </span>
                  <div className="need-text">
                    <b>{n.title}</b>
                    <span>{n.text}</span>
                  </div>
                  <span className={"chip " + n.tone}>{n.chip}</span>
                  <Link href={n.href} className="go">
                    {n.go}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="pane rise" style={rise(2)} data-tour="now">
          <div className="pane-head">
            <div>
              <h2>Right now</h2>
              <p>On every tablet, as of the last sync</p>
            </div>
          </div>
          <div className="pane-in">
            {ctx.mode === "restaurant" && now.tables > 0 ? (
              <>
                <div className="now-big">
                  <strong>{inUse}</strong>
                  <span>of {plural(now.tables, "table", "tables")} in use</span>
                </div>
                {/* past sixty the beads would be hairs: the two counts say it */}
                {now.tables <= 60 && (
                  <div className="seats" role="img" aria-label={`${inUse} of ${now.tables} tables in use`}>
                    {Array.from({ length: now.tables }, (_, i) => (
                      <i key={i} className={i < inUse ? "on" : undefined} style={rise(i)} />
                    ))}
                  </div>
                )}
                <div className="seats-key">
                  <span>
                    <i className="on" />
                    In use {inUse}
                  </span>
                  <span>
                    <i />
                    Free {now.tables - inUse}
                  </span>
                </div>
              </>
            ) : (
              <div className="now-big" style={{ paddingBottom: 14 }}>
                <strong>{now.open_n}</strong>
                <span>{ctx.mode === "retail" ? (now.open_n === 1 ? "open sale" : "open sales") : now.open_n === 1 ? "open order" : "open orders"}</span>
              </div>
            )}
            <NowRow
              icon={ClipboardList}
              label={ctx.mode === "retail" ? "Open sales" : "Open orders"}
              href={now.can ? "/backoffice/reports/orders#open" : undefined}
              hint={
                now.open_n === 0
                  ? "Nothing is waiting to be paid"
                  : [now.open_amount != null ? `${fmtRs(now.open_amount)} of items` : null, now.open_oldest != null ? `oldest ${age(now.open_oldest)}` : null]
                      .filter(Boolean)
                      .join(" · ") || "Waiting to be paid"
              }
            >
              <span className="now-val">{now.open_n}</span>
            </NowRow>
            {ctx.mode === "restaurant" && ctx.premium && (
            <NowRow
              icon={CalendarClock}
              label="Bookings today"
              href="/backoffice/bookings"
              hint={
                now.book_n === 0
                  ? "None for today"
                  : plural(now.book_guests, "guest", "guests") +
                    (now.book_next ? ` · next ${now.book_next.clock}, ${now.book_next.name} (${now.book_next.size})` : " · none still to come")
              }
            >
              <span className="now-val">{now.book_n}</span>
            </NowRow>
            )}
            <NowRow
              icon={Timer}
              label={`Day${on}`}
              href={till ? `/backoffice/reports/day-close?till=${till}` : "/backoffice/reports/day-close"}
              hint={
                now.shift
                  ? `Since ${at(now.shift.since)}${now.shift.by ? `, opened by ${now.shift.by}` : ""}${now.days_open > 1 ? ` · open on ${now.days_open} tills` : ""}`
                  : its ? "Not open on this till" : "Not open on any till"
              }
            >
              <span className={now.shift ? "chip lime" : "chip"}>{now.shift ? "Open" : "Not open"}</span>
            </NowRow>
          </div>
        </section>
      </div>

      {ctx.mode === "restaurant" && ctx.premium && (
      <section className="pane rise" style={{ ...rise(3), marginBottom: 8 }}>
        <div className="pane-head">
          <div>
            <h2>Next bookings</h2>
            <p>{now.up_n === 0 ? "None on the list from here on" : `${plural(now.up_n, "booking", "bookings")} still to come`}</p>
          </div>
          <More href="/backoffice/bookings">Open bookings</More>
        </div>
        <div className="pane-in">
          {coming.length === 0 ? (
            <p className="dash-empty">No bookings coming up. One taken on a tablet or added under Bookings shows here.</p>
          ) : (
            <div className="next">
              {coming.map((b, i) => (
                <div key={i} className={(b.day === now.today ? "today" : "") + (b.status === "pending" ? " pending" : "")}>
                  <div className="next-when">
                    <b>{dayName(b.day, now.today)}</b>
                    <small>{away(b.at, b.day, now.today)}</small>
                  </div>
                  <div className="next-name">{b.name}</div>
                  <div className="next-sub">{[b.clock, plural(b.size, "guest", "guests"), b.tbl ? `Table ${b.tbl}` : b.area].filter(Boolean).join(" · ")}</div>
                  {b.status === "pending" && <span className="chip amber">To confirm</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
      )}
    </>
  );

  if (!cur) {
    return (
      <div className="home">
        {head}
        <div className="note warn" style={{ marginTop: 16 }}>
          Your role does not include seeing reports, so the sales figures are left out.
        </div>
      </div>
    );
  }

  const net = (r: Range) => r.gross - r.tax;
  const avg = (r: Range) => (r.accounts > 0 ? Math.round(r.gross / r.accounts) : 0);
  // a shop has no accounts at tables and counts no guests: its own words, and its refunds in their place
  const shop = ctx.mode === "retail";
  // the days that have happened, for the tiles' small curves: a day still to come is not a day of no sales
  const past = cur.days.filter((d) => d.day <= now.today);
  const trend = (values: number[], unit: "rs" | "n") => (past.length > 1 ? { values, labels: past.map((d) => named(d.day)), unit } : undefined);
  const kpis: { label: string; value: string; now: number; before: number | null | undefined; money: boolean; note: string; lower?: true; trend?: Stat["trend"]; href?: string }[] = [
    { label: "Total gross sales", value: fmtRs(cur.gross), now: cur.gross, before: prev?.gross, money: true, trend: trend(past.map((d) => d.gross), "rs"), href: `/backoffice/reports/sales?${days}`,
      note: cur.discounts !== 0 || cur.refunds !== 0 ? `After ${fmtRs(cur.discounts)} of discounts and ${fmtRs(cur.refunds)} of refunds` : "Paid by customers, after discounts and refunds" },
    { label: "Total net sales", value: fmtRs(net(cur)), now: net(cur), before: prev && net(prev), money: true, note: "Gross sales less VAT", trend: trend(past.map((d) => d.gross - d.tax), "rs"), href: `/backoffice/reports/sales?${days}` },
    { label: "Total taxes", value: fmtRs(cur.tax), now: cur.tax, before: prev?.tax, money: true, note: "VAT inside those sales", trend: trend(past.map((d) => d.tax), "rs"), href: `/backoffice/reports/tax?${days}` },
    shop
      ? { label: "Sales", value: String(cur.accounts), now: cur.accounts, before: prev?.accounts, money: false, note: "Sales paid in the period", trend: trend(past.map((d) => d.n), "n") }
      : { label: "Closed accounts", value: String(cur.accounts), now: cur.accounts, before: prev?.accounts, money: false, note: "Orders paid in the period", trend: trend(past.map((d) => d.n), "n") },
    shop
      ? { label: "Average per sale", value: fmtRs(avg(cur)), now: avg(cur), before: prev && avg(prev), money: true, note: "Gross sales over the sales paid", trend: trend(past.map((d) => (d.n > 0 ? Math.round(d.gross / d.n) : 0)), "rs") }
      : { label: "Average per order", value: fmtRs(avg(cur)), now: avg(cur), before: prev && avg(prev), money: true, note: "Gross sales over closed accounts", trend: trend(past.map((d) => (d.n > 0 ? Math.round(d.gross / d.n) : 0)), "rs") },
    shop
      ? { label: "Refunds", value: fmtRs(cur.refunds), now: cur.refunds, before: prev?.refunds, money: true, note: "Given back on refund receipts", lower: true, trend: trend(past.map((d) => d.refunds), "rs") }
      : { label: "Guests served", value: String(cur.covers), now: cur.covers, before: prev?.covers, money: false,
          note: cur.covers > 0 ? `${fmtRs(Math.round(cur.seated / cur.covers))} a guest, on the orders that say how many` : "Guests entered on the orders paid" },
  ];
  const stats: Stat[] = kpis.map((k) => {
    const d = k.before == null ? null : change(k.now, k.before);
    return {
      label: k.label, value: k.value, note: k.note, trend: k.trend, href: k.href,
      before: k.before == null ? undefined : k.money ? fmtRs(k.before) : String(k.before),
      // more refunds is worse: its rise is drawn as bad news
      delta: d && { text: d.text, up: d.up, good: d.up !== Boolean(k.lower) },
    };
  });

  const itemsTop = Math.max(1, ...cur.top.map((r) => r.amount));
  const hours = (() => {
    if (cur.hours.length === 0) return [];
    const by = new Map(cur.hours.map((h) => [h.hour, h]));
    const lo = cur.hours[0].hour, hi = cur.hours[cur.hours.length - 1].hour;
    return Array.from({ length: hi - lo + 1 }, (_, i) => by.get(lo + i) ?? { hour: lo + i, n: 0, amount: 0 });
  })();
  const peak = hours.reduce((a, h) => (h.amount > a.amount ? h : a), { hour: 0, n: 0, amount: 0 });
  const hh = (h: number) => String(h).padStart(2, "0") + ":00";
  const slices = (rows: Split[], none: string) => rows.map((r) => ({ label: r.name ?? none, value: r.amount, sub: plural(r.n, "receipt", "receipts") }));
  const nothing = <p className="dash-empty">Nothing sold in these days.</p>;

  return (
    <div className="home">
      {head}
      <div className="dash-sub">
        <h2>Sales</h2>
        <span>For the days picked{on}</span>
      </div>
      <div className="dash-controls no-print">
        <div data-tour="days">
          <RangePicker from={from} to={to} presets={data.options} today={now.today} path="/backoffice" keep={[compare && "compare=1", till && `till=${till}`].filter(Boolean).join("&")} />
        </div>
        <span className="spacer" />
        <Stretch on={compare} label="Compare data" href={href(from, to, !compare)} />
      </div>

      <div className="eu-stats" data-tour="stats">
        {stats.map((st, i) => (
          <StatCard key={st.label} s={st} i={i} />
        ))}
      </div>

      <div className="dash-split">
        <div data-tour="chart" className="eu-cell">
          <Card title="Gross sales by day" lede={`${long(from)} - ${long(to)}`} action={<More href={`/backoffice/reports/sales?${days}`}>Sales summary</More>}>
            <AreaChart
              points={cur.days.map((d) => ({ key: d.day, label: short(d.day), long: named(d.day), value: d.gross }))}
              before={prev ? prev.days.map((d) => d.gross) : null}
              beforeLabel={`${long(data.prevFrom)} - ${long(data.prevTo)}`}
              upto={past.length}
              unit="rs"
              label="Gross sales by day"
            />
            {prev && (
              <div className="legend">
                <span>
                  <i />
                  This period
                </span>
                <span>
                  <i className="prev" />
                  {long(data.prevFrom)} - {long(data.prevTo)}
                </span>
              </div>
            )}
          </Card>
        </div>
        <Card title="Top sellers" lede={ctx.mode === "retail" ? "By what they brought in" : "By what they brought in, add-ons included"} action={<More href={`/backoffice/reports/items?${days}`}>{ctx.mode === "retail" ? "Product sales" : "Item sales"}</More>}>
          {cur.top.length === 0 ? (
            nothing
          ) : (
            <ul className="rank">
              {cur.top.map((r, i) => (
                <li key={r.name}>
                  <div className="rank-row">
                    <em>{i + 1}</em>
                    <b>{r.name}</b>
                    <strong>{fmtRs(r.amount)}</strong>
                  </div>
                  <span className="bar">
                    <i style={{ width: `${Math.max(0, (r.amount / itemsTop) * 100)}%` }} />
                  </span>
                  <small>
                    {fmtQty(r.qty)} sold{r.cat ? ` · ${r.cat}` : ""}
                  </small>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* a shop's sales are all rung up at the counter: it has no order types to show */}
      <div className={ctx.mode === "retail" ? "grid-2" : "grid-3 even"}>
        <Card title="Payment methods" lede="How the money came in">
          {cur.payments.length === 0 ? nothing : <DonutChart slices={slices(cur.payments, "Unknown")} unit="rs" centre="Taken" label="Payment methods" />}
        </Card>
        {ctx.mode !== "retail" && (
          <Card title="Order types" lede="Tables, takeaway, delivery, counter">
            {cur.dining.length === 0 ? nothing : <DonutChart slices={slices(cur.dining, "Not set")} unit="rs" centre="Sales" label="Order types" />}
          </Card>
        )}
        <Card title="Categories" lede={ctx.mode === "retail" ? "What was charged, before a discount on a whole sale" : "What was charged, before a discount on a whole bill"} action={<More href={`/backoffice/reports/items?${days}&group=category`}>All</More>}>
          {cur.cats.length === 0 ? nothing : <DonutChart slices={cur.cats.map((r) => ({ label: r.name, value: r.amount, sub: `${fmtQty(r.qty)} sold` }))} unit="rs" centre="Charged" label="Categories" />}
        </Card>
      </div>

      <div className="dash-split">
        <Card
          title="Sales by hour"
          lede={peak.amount > 0 ? `Busiest from ${hh(peak.hour)} to ${hh(peak.hour + 1)}: ${fmtRs(peak.amount)} on ${plural(peak.n, "receipt", "receipts")}` : "When the money comes in"}
        >
          {hours.length === 0 ? (
            nothing
          ) : (
            <BarChart
              bars={hours.map((h) => ({ label: String(h.hour).padStart(2, "0"), long: `${hh(h.hour)} to ${hh(h.hour + 1)}`, value: h.amount, sub: plural(h.n, "receipt", "receipts") }))}
              unit="rs"
              label="Sales by hour of the day"
            />
          )}
        </Card>
        <Card title="Staff" lede="Who took the payments">
          <Shares rows={cur.staff} total={cur.gross} none="Not recorded" />
        </Card>
      </div>

      <Card title="Latest receipts" lede={`The last six${on}, whatever days are picked`} action={<More href={till ? `/backoffice/receipts?till=${till}` : "/backoffice/receipts"}>All receipts</More>} flush>
        {data.recent.length === 0 ? (
          <p className="dash-empty">No receipts yet. They appear here as the tills sync.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Receipt</th>
                <th>When</th>
                <th>Order</th>
                <th>Staff</th>
                <th>Paid by</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((r) => (
                <tr key={r.number}>
                  <td className="strong">
                    {r.number} {r.type === "refund" && <span className="badge red">Refund</span>}
                  </td>
                  <td>{at(r.at)}</td>
                  <td>{r.tbl ? `Table ${r.tbl}` : [r.order_no, r.order_name].filter(Boolean).join(" · ") || <span className="muted">Direct sale</span>}</td>
                  <td>{r.staff ?? <span className="muted">Not recorded</span>}</td>
                  <td>{r.paid_by ?? ""}</td>
                  <td className="num strong">{fmtRs(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
