-- 0160_branch_logins.sql — a back office login that sees its own branches only
-- (docs/superpowers/specs/2026-12-23-many-branches-design.md, section 2).
--
-- Who is limited: a member of staff who works at some of the account's branches and not all (employee_stores, "Works
-- at" on the Staff page). A role that holds everything (*) never is, nor is someone on no branch at all, whom the
-- tills too let in everywhere (Staff.kt). There is no new switch: where someone works is where they look.
--
--   employee_branches(employee)   the branches they are limited to; null is every branch, {} is none.
--
-- How it is held, in two settings of the transaction, written by web/lib/db.ts beside app.tenant_id and never by a
-- till (whose sync is as it was). Each is a list of branches, {uuid,uuid}; empty or absent is every branch.
--
--   app.read_branches    a page that reads (a read-only transaction). Restrictive row policies hide the other
--                        branches' rows from every table that has a branch: a page that forgot to filter shows less,
--                        never more. Not set in a transaction that writes, on purpose: the stock engine reads every
--                        branch to keep an item's total right (stock_level_for, 0067), and a level hidden from it
--                        would be made again out of the total.
--   app.write_branches   a transaction that writes. Triggers refuse, out loud, a row of another branch (other-branch)
--                        and anything the whole company shares (company-only): products, prices, taxes, settings,
--                        roles. An error, not a policy, because a policy would leave the row out in silence and half
--                        a change would be saved.
--
-- What stays shared: customers and their money (accounts, deposits, credit notes: a balance is the sum of every
-- branch's bills), suppliers. Those pages read with no limit (readShared in db.ts).
--
--   branch_list()        every branch's id, name and address, for a limited login: who stock can be asked of.
--   branch_stock(items)  how many each branch holds, never at what cost.
--   staff_mine(emp)      whether somebody works where this reader sees, for the lists of staff to pick from.
--   stock_seen()         an item's total as this reader may see it: their own branches' levels when they are limited.
--
-- Never edit after merge.

create or replace function branch_read() returns uuid[]
language sql stable as $fn$ select nullif(current_setting('app.read_branches', true), '')::uuid[] $fn$;

create or replace function branch_write() returns uuid[]
language sql stable as $fn$ select nullif(current_setting('app.write_branches', true), '')::uuid[] $fn$;

-- is this branch one the transaction may work with, whichever kind it is
create or replace function branch_mine(p_store uuid) returns boolean
language sql stable as $fn$
  select (branch_read() is null or p_store = any(branch_read())) and (branch_write() is null or p_store = any(branch_write()))
$fn$;

-- The owner's rights: a limited reader sees its own branches only, and could not tell that there are others.
create or replace function employee_branches(p_employee uuid) returns uuid[]
language sql stable security definer set search_path = public, pg_temp as $fn$
  with e as (
    select e.id, e.tenant_id, coalesce(r.permissions ? '*', false) as everything
      from employees e left join roles r on r.tenant_id = e.tenant_id and r.id = e.role_id
     where e.id = p_employee and (current_tenant_id() is null or e.tenant_id = current_tenant_id())
  ), at as (
    select es.store_id, s.id is not null as live, s.created_at
      from e join employee_stores es on es.tenant_id = e.tenant_id and es.employee_id = e.id and es.deleted_at is null
      left join stores s on s.tenant_id = es.tenant_id and s.id = es.store_id and s.deleted_at is null
  )
  select case
    when not exists (select 1 from e) then '{}'::uuid[]
    when (select everything from e) then null
    when not exists (select 1 from at) then null
    when not exists (select 1 from stores s, e where s.tenant_id = e.tenant_id and s.deleted_at is null
                       and not exists (select 1 from at where at.store_id = s.id)) then null
    else array(select store_id from at where live order by created_at, store_id)
  end
$fn$;

-- Is this one of the reader's colleagues: somebody who works at a branch the reader sees, or at every branch. For the
-- lists of staff a page offers to pick from. (A name on a receipt or a movement of the reader's own branch is shown
-- whoever it is, so this is not a policy on the table.)
create or replace function staff_mine(p_employee uuid) returns boolean
language sql stable set search_path = public as $fn$
  select branch_read() is null or coalesce(employee_branches(p_employee) && branch_read(), true)
$fn$;

create or replace function branch_list() returns table (id uuid, name text, address text)
language sql stable security definer set search_path = public, pg_temp as $fn$
  select s.id, s.name, s.address from stores s
   where s.tenant_id = current_tenant_id() and s.deleted_at is null order by s.created_at, s.id
$fn$;

create or replace function branch_stock(p_items uuid[] default null)
returns table (store_id uuid, item_id uuid, variant_id uuid, qty integer, reorder_point integer, reorder_qty integer)
language sql stable security definer set search_path = public, pg_temp as $fn$
  select l.store_id, l.item_id, l.variant_id, l.qty, l.reorder_point, l.reorder_qty
    from stock_levels l join stores s on s.tenant_id = l.tenant_id and s.id = l.store_id and s.deleted_at is null
   where l.tenant_id = current_tenant_id() and l.deleted_at is null and (p_items is null or l.item_id = any(p_items))
$fn$;

create or replace function stock_seen(p_tenant uuid, p_item uuid, p_total integer) returns integer
language sql stable set search_path = public as $fn$
  select case when branch_read() is null then coalesce(p_total, 0)
              else (select coalesce(sum(l.qty), 0)::int from stock_levels l where l.tenant_id = p_tenant and l.item_id = p_item and l.deleted_at is null) end
$fn$;

revoke all on function employee_branches(uuid), branch_list(), branch_stock(uuid[]) from public;
grant execute on function employee_branches(uuid), branch_list(), branch_stock(uuid[]) to app_user;

-- ---- reading: the other branches' rows are not there ----
-- Each setting is read once for a query, not once for a row: (select ...) makes it an init plan.
do $do$
declare t text;
begin
  foreach t in array array[
    'account_bills','account_payments','bookings','cash_movements','credit_notes','day_closes','deliveries','deposits',
    'drawer_counts','floor_elements','invoice_series','invoices','mra_records','pos_devices','printers',
    'purchase_orders','receipts','shifts','stock_counts','stock_levels','stock_movements','store_item_overrides','tables',
    'tablet_codes','tickets','till_requests','timeclock_punches']
  loop
    execute format('drop policy if exists branch_read on %I', t);
    execute format('create policy branch_read on %I as restrictive for select
      using ((select branch_read()) is null or store_id = any((select branch_read())::uuid[]))', t);
  end loop;
end $do$;
drop policy if exists branch_read on stores;
create policy branch_read on stores as restrictive for select
  using ((select branch_read()) is null or id = any((select branch_read())::uuid[]));

-- ---- writing: another branch's row, or one the company shares, is refused ----
create or replace function branch_guard() returns trigger
language plpgsql as $fn$
declare v uuid[] := branch_write();
begin
  if v is not null then
    if TG_OP <> 'INSERT' and not coalesce(old.store_id = any(v), false) then raise exception 'other-branch'; end if;
    if TG_OP <> 'DELETE' and not coalesce(new.store_id = any(v), false) then raise exception 'other-branch'; end if;
  end if;
  if TG_OP = 'DELETE' then return old; end if;
  return new;
end $fn$;

-- a line has no branch of its own: its paper's is asked. Arguments: the paper's table, the line's column naming it.
create or replace function branch_guard_line() returns trigger
language plpgsql as $fn$
declare
  v uuid[] := branch_write();
  v_store uuid;
  v_paper uuid := (to_jsonb(case when TG_OP = 'DELETE' then old else new end) ->> TG_ARGV[1])::uuid;
begin
  if v is not null then
    execute format('select store_id from %I where id = $1', TG_ARGV[0]) into v_store using v_paper;
    if not coalesce(v_store = any(v), false) then raise exception 'other-branch'; end if;
  end if;
  if TG_OP = 'DELETE' then return old; end if;
  return new;
end $fn$;

create or replace function company_guard() returns trigger
language plpgsql as $fn$
begin
  if branch_write() is not null then raise exception 'company-only'; end if;
  if TG_OP = 'DELETE' then return old; end if;
  return new;
end $fn$;

-- Staff: a limited login changes those who work inside its own branches, and nobody who holds everything.
create or replace function employee_guard() returns trigger
language plpgsql set search_path = public as $fn$
declare
  v uuid[] := branch_write();
  v_at uuid[];
begin
  if v is null then
    if TG_OP = 'DELETE' then return old; end if;
    return new;
  end if;
  if TG_OP = 'DELETE' then raise exception 'company-only'; end if;
  if exists (select 1 from roles where tenant_id = new.tenant_id and id = new.role_id and permissions ? '*') then
    raise exception 'company-only';
  end if;
  if TG_OP = 'UPDATE' then
    v_at := employee_branches(old.id);
    if v_at is null or not (v_at <@ v) then raise exception 'other-branch'; end if;
  end if;
  return new;
end $fn$;

-- The WHEN is what keeps this free for a till: nothing is called while no limit is set.
do $do$
declare
  t text;
  cols text;
  limited constant text := $w$when (coalesce(current_setting('app.write_branches', true), '') <> '')$w$;
begin
  foreach t in array array[
    'account_bills','account_payments','bookings','cash_movements','credit_notes','day_closes','deliveries','deposits',
    'drawer_counts','employee_stores','floor_elements','invoice_series','invoices','mra_records','pos_devices','printers',
    'purchase_orders','receipts','shifts','stock_counts','stock_levels','stock_movements','store_item_overrides','tables',
    'tablet_codes','tickets','till_requests','timeclock_punches']
  loop
    execute format('drop trigger if exists trg_branch on %I', t);
    execute format('create trigger trg_branch before insert or update or delete on %I for each row %s execute function branch_guard()', t, limited);
  end loop;

  for t, cols in select * from (values
    ('payment_corrections', '''receipts'', ''receipt_id'''), ('receipt_reviews', '''receipts'', ''receipt_id'''),
    ('stock_count_lines', '''stock_counts'', ''count_id'''), ('purchase_order_lines', '''purchase_orders'', ''order_id'''),
    ('delivery_lines', '''deliveries'', ''delivery_id'''), ('deposit_payments', '''deposits'', ''deposit_id'''),
    ('invoice_lines', '''invoices'', ''invoice_id'''), ('invoice_payments', '''invoices'', ''invoice_id''')) as x(a, b)
  loop
    execute format('drop trigger if exists trg_branch on %I', t);
    execute format('create trigger trg_branch before insert or update or delete on %I for each row %s execute function branch_guard_line(%s)', t, limited, cols);
  end loop;

  foreach t in array array[
    'tenants','stores','roles','pos_settings','taxes','item_taxes','payment_types','dining_options','categories','discounts',
    'modifiers','modifier_groups','item_modifier_groups','promotions','invoice_setup']
  loop
    execute format('drop trigger if exists trg_branch on %I', t);
    execute format('create trigger trg_branch before insert or update or delete on %I for each row %s execute function company_guard()', t, limited);
  end loop;

  -- A product is the company's, but its total and its last cost follow the stock: a branch that receives a delivery
  -- or adjusts its shelf writes those two, and nothing else of it.
  foreach t in array array['items', 'item_variants'] loop
    select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
     where table_schema = 'public' and table_name = t
       and column_name not in ('id', 'tenant_id', 'stock_qty', 'cost', 'created_at', 'updated_at', 'server_seq');
    execute format('drop trigger if exists trg_branch on %I', t);
    execute format('create trigger trg_branch before insert or delete or update of %s on %I for each row %s execute function company_guard()', cols, t, limited);
  end loop;
end $do$;

drop trigger if exists trg_branch on employees;
create trigger trg_branch before insert or update or delete on employees
  for each row when (coalesce(current_setting('app.write_branches', true), '') <> '') execute function employee_guard();
