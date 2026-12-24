-- 0161_transfers_in_transit.sql — stock on its way between branches, and a branch asking for it
-- (docs/superpowers/specs/2026-12-23-many-branches-design.md, sections 3 and 4).
--
-- 0138 moves stock in one step: right for two shops with one person over both, wrong for twenty with a manager in
-- each, where nobody can say what arrived at a shop they are not in. That way stays (stock_transfer, unchanged) for
-- someone who works at both ends. Beside it:
--
--   stock_transfer_send      it leaves the sending branch now, and is on its way: held by neither shelf.
--   stock_transfer_receive   the receiving branch says what arrived, line by line. All that was sent arrives in its
--                            books at the cost it left at, and what did not is written off there as lost, under the
--                            same transfer, so the loss is in the Losses report and not in nobody's hands.
--   stock_transfer_cancel    the sending branch calls back what has not been received; it goes back on its shelf.
--
--   stock_transfers.status   sent, received or cancelled. Every transfer made in one step is received.
--   Still a record: the only change let through is a sent one being closed, once.
--
--   stock_requests           R-0001: a branch asks another for stock. It is answered by a transfer made from it, or
--                            declined with a word why; the asking branch can take it back. Nothing moves by asking.
--
-- Who: sending and declining take Adjust stock (stock.adjust) at the sending branch; asking and receiving take that
-- or Receive deliveries (stock.receive) at the other. "At" is employee_branches (0160): asked here, in the database.
--
-- A transfer's moves are under its id, and the engine lets a paper move a product in a shop once (0067), so what
-- comes back to the sender is under 'transfer_back' and what was lost under 'transfer_short'.
--
-- Source: next_doc_number and purge_transactions are their live definitions (0138's and 0159's), with R- and the two
-- request tables added. Never edit after merge.

alter table doc_counters drop constraint if exists doc_counters_kind_check;
alter table doc_counters add constraint doc_counters_kind_check check (kind in ('po', 'delivery', 'count', 'transfer', 'request'));

create or replace function next_doc_number(p_tenant uuid, p_kind text) returns text
language plpgsql set search_path = public as $fn$
declare v_n integer;
begin
  insert into doc_counters (tenant_id, kind, next_no) values (p_tenant, p_kind, 2)
    on conflict (tenant_id, kind) do update set next_no = doc_counters.next_no + 1
    returning next_no - 1 into v_n;
  return (case p_kind when 'po' then 'PO-' when 'delivery' then 'D-' when 'transfer' then 'T-' when 'request' then 'R-' else 'C-' end)
    || lpad(v_n::text, greatest(4, length(v_n::text)), '0');
end $fn$;

-- ---- a transfer that is on its way ----
alter table stock_transfers add column if not exists status text not null default 'received';
alter table stock_transfers drop constraint if exists stock_transfers_status_check;
alter table stock_transfers add constraint stock_transfers_status_check check (status in ('sent', 'received', 'cancelled'));
alter table stock_transfers add column if not exists closed_at timestamptz;
alter table stock_transfers add column if not exists closed_by uuid;
alter table stock_transfer_lines add column if not exists received_qty integer;
alter table stock_transfer_lines drop constraint if exists stock_transfer_lines_received_check;
alter table stock_transfer_lines add constraint stock_transfer_lines_received_check check (received_qty between 0 and qty);
create index if not exists idx_stock_transfers_sent on stock_transfers (tenant_id, to_store) where status = 'sent';

create or replace function transfer_guard() returns trigger
language plpgsql as $fn$
declare
  v_was jsonb;
  v_now jsonb;
  v_open constant text[] := array['status', 'closed_at', 'closed_by', 'received_qty', 'updated_at', 'server_seq'];
begin
  if TG_OP = 'DELETE' then
    -- as block_update lets a purge through
    if current_user <> 'app_user' and old.tenant_id::text = current_setting('app.purge_tenant', true) then return old; end if;
    raise exception 'table % is insert-only', TG_TABLE_NAME;
  end if;
  v_was := to_jsonb(old);
  v_now := to_jsonb(new);
  if v_was - v_open is distinct from v_now - v_open then raise exception 'table % is insert-only', TG_TABLE_NAME; end if;
  if TG_TABLE_NAME = 'stock_transfers' then
    if v_was ->> 'status' <> 'sent' or v_now ->> 'status' = 'sent' then raise exception 'not-on-its-way'; end if;
  elsif v_was ->> 'received_qty' is not null or v_now ->> 'received_qty' is null then
    raise exception 'not-on-its-way';
  end if;
  return new;
end $fn$;
drop trigger if exists trg_no_update on stock_transfers;
create trigger trg_no_update before update or delete on stock_transfers for each row execute function transfer_guard();
drop trigger if exists trg_no_update on stock_transfer_lines;
create trigger trg_no_update before update or delete on stock_transfer_lines for each row execute function transfer_guard();
grant update (status, closed_at, closed_by, updated_at, server_seq) on stock_transfers to app_user;
grant update (received_qty, updated_at, server_seq) on stock_transfer_lines to app_user;

-- ---- what a branch asks for ----
create table if not exists stock_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  number text not null,
  for_store uuid not null,
  from_store uuid not null,
  status text not null default 'open' check (status in ('open', 'sent', 'declined', 'cancelled')),
  note text,
  answer text,
  employee_id uuid,
  transfer_id uuid,
  closed_at timestamptz,
  closed_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  unique (tenant_id, number),
  check (for_store <> from_store),
  foreign key (tenant_id, for_store) references stores (tenant_id, id) on delete cascade,
  foreign key (tenant_id, from_store) references stores (tenant_id, id) on delete cascade
);
create table if not exists stock_request_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  request_id uuid not null,
  item_id uuid not null,
  variant_id uuid,
  qty integer not null check (qty > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  foreign key (tenant_id, request_id) references stock_requests (tenant_id, id) on delete cascade
);
do $do$
declare t text;
begin
  foreach t in array array['stock_requests', 'stock_request_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id())', t);
    execute format('drop trigger if exists trg_touch on %I', t);
    execute format('create trigger trg_touch before insert or update on %I for each row execute function touch_row()', t);
    execute format('create index if not exists idx_%s_tenant_seq on %I (tenant_id, server_seq)', t, t);
  end loop;
end $do$;
create index if not exists idx_stock_requests_open on stock_requests (tenant_id, from_store) where status = 'open';
create index if not exists idx_stock_request_lines_request on stock_request_lines (tenant_id, request_id);

-- both ends of a paper see it (0160); its lines go with it
drop policy if exists branch_read on stock_transfers;
create policy branch_read on stock_transfers as restrictive for select
  using ((select branch_read()) is null or from_store = any((select branch_read())::uuid[]) or to_store = any((select branch_read())::uuid[]));
drop policy if exists branch_read on stock_requests;
create policy branch_read on stock_requests as restrictive for select
  using ((select branch_read()) is null or from_store = any((select branch_read())::uuid[]) or for_store = any((select branch_read())::uuid[]));
drop policy if exists branch_read on stock_transfer_lines;
create policy branch_read on stock_transfer_lines as restrictive for select
  using ((select branch_read()) is null or exists (select 1 from stock_transfers t where t.id = transfer_id));
drop policy if exists branch_read on stock_request_lines;
create policy branch_read on stock_request_lines as restrictive for select
  using ((select branch_read()) is null or exists (select 1 from stock_requests r where r.id = request_id));

-- ---- the moves ----

-- does this person work at that branch
create or replace function works_at(p_emp uuid, p_store uuid) returns boolean
language sql stable set search_path = public as $fn$
  select p_store is not null and coalesce(p_store = any(employee_branches(p_emp)), true)
$fn$;

-- the lines asked for, one for each product or variant, checked: what both a transfer and a request begin with
create or replace function stock_lines_of(p_tenant uuid, p_lines jsonb)
returns table (item uuid, variant uuid, qty integer)
language plpgsql set search_path = public as $fn$
declare r record;
begin
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'no-lines'; end if;
  if exists (select 1 from jsonb_to_recordset(p_lines) as l(item uuid, variant uuid, qty int) where l.item is null or l.qty is null or l.qty <= 0) then
    raise exception 'bad-quantity';
  end if;
  for r in select l.item, l.variant, sum(l.qty)::int as qty
             from jsonb_to_recordset(p_lines) as l(item uuid, variant uuid, qty int)
            group by l.item, l.variant order by l.item, l.variant nulls first
  loop
    perform stock_line_ok(p_tenant, r.item, r.variant);
    item := r.item; variant := r.variant; qty := r.qty;
    return next;
  end loop;
end $fn$;

create or replace function stock_transfer_send(
  p_tenant uuid, p_emp uuid, p_from uuid, p_to uuid, p_lines jsonb, p_note text, p_request uuid
) returns uuid
language plpgsql set search_path = public as $fn$
declare
  v_id uuid := gen_random_uuid();
  v_number text;
  v_to_name text;
  v_line record;
  v_level stock_levels%rowtype;
  v_out uuid;
  v_cost numeric;
  v_req stock_requests%rowtype;
begin
  if not coalesce(has_perm(p_emp, 'stock.adjust'), false) then raise exception 'forbidden'; end if;
  if p_from is null or p_to is null then raise exception 'unknown-store'; end if;
  if p_from = p_to then raise exception 'same-branch'; end if;
  if (select count(*) from stores where tenant_id = p_tenant and id in (p_from, p_to) and deleted_at is null) <> 2 then raise exception 'unknown-store'; end if;
  if not works_at(p_emp, p_from) then raise exception 'other-branch'; end if;
  if p_request is not null then
    select * into v_req from stock_requests where tenant_id = p_tenant and id = p_request for update;
    if not found or v_req.status <> 'open' then raise exception 'request-closed'; end if;
    if v_req.from_store <> p_from or v_req.for_store <> p_to then raise exception 'request-other-branch'; end if;
  end if;

  -- every level first, in one order, checked under its lock; then the moves (0138 says why)
  for v_line in select * from stock_lines_of(p_tenant, p_lines) loop
    v_level := stock_level_for(p_tenant, p_from, v_line.item, v_line.variant);
    if v_level.qty < v_line.qty then raise exception 'not-enough-stock:%:%', v_line.item, v_level.qty; end if;
  end loop;

  select name into v_to_name from stores where id = p_to;
  v_number := next_doc_number(p_tenant, 'transfer');
  insert into stock_transfers (id, tenant_id, number, from_store, to_store, note, employee_id, status)
    values (v_id, p_tenant, v_number, p_from, p_to, nullif(btrim(coalesce(p_note, '')), ''), p_emp, 'sent');
  for v_line in select * from stock_lines_of(p_tenant, p_lines) loop
    v_out := stock_move(p_tenant, p_from, v_line.item, v_line.variant, -v_line.qty, 'transfer_out', null, 'transfer', v_id, p_emp,
      'Transfer ' || v_number || ' to ' || v_to_name);
    select unit_cost into v_cost from stock_movements where id = v_out;
    insert into stock_transfer_lines (tenant_id, transfer_id, item_id, variant_id, qty, unit_cost)
      values (p_tenant, v_id, v_line.item, v_line.variant, v_line.qty, v_cost);
  end loop;
  if p_request is not null then
    update stock_requests set status = 'sent', transfer_id = v_id, closed_at = now(), closed_by = p_emp where id = p_request;
  end if;
  return v_id;
end $fn$;

-- p_got: [{"line": <line id>, "qty": <what arrived, in thousandths>}]. A line left out arrived whole.
create or replace function stock_transfer_receive(p_tenant uuid, p_emp uuid, p_transfer uuid, p_got jsonb) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_t stock_transfers%rowtype;
  v_from_name text;
  v_line record;
  v_short integer := 0;
begin
  if not coalesce(has_perm(p_emp, 'stock.receive') or has_perm(p_emp, 'stock.adjust'), false) then raise exception 'forbidden'; end if;
  select * into v_t from stock_transfers where tenant_id = p_tenant and id = p_transfer and deleted_at is null for update;
  if not found then raise exception 'unknown-transfer'; end if;
  if not works_at(p_emp, v_t.to_store) then raise exception 'other-branch'; end if;
  if v_t.status <> 'sent' then raise exception 'not-on-its-way'; end if;
  if exists (
    select 1 from jsonb_to_recordset(coalesce(p_got, '[]'::jsonb)) as g(line uuid, qty int)
      left join stock_transfer_lines l on l.tenant_id = p_tenant and l.transfer_id = p_transfer and l.id = g.line
     where l.id is null or g.qty is null or g.qty < 0 or g.qty > l.qty
  ) then raise exception 'bad-quantity'; end if;

  for v_line in select item_id, variant_id from stock_transfer_lines where tenant_id = p_tenant and transfer_id = p_transfer
                 order by item_id, variant_id nulls first loop
    perform stock_level_for(p_tenant, v_t.to_store, v_line.item_id, v_line.variant_id);
  end loop;
  select name into v_from_name from stores where id = v_t.from_store;
  for v_line in
    select l.*, coalesce((select min(g.qty) from jsonb_to_recordset(coalesce(p_got, '[]'::jsonb)) as g(line uuid, qty int) where g.line = l.id), l.qty) as got
      from stock_transfer_lines l where l.tenant_id = p_tenant and l.transfer_id = p_transfer
     order by l.item_id, l.variant_id nulls first
  loop
    perform stock_move(p_tenant, v_t.to_store, v_line.item_id, v_line.variant_id, v_line.qty, 'transfer_in', nullif(v_line.unit_cost, 0),
      'transfer', p_transfer, p_emp, 'Transfer ' || v_t.number || ' from ' || v_from_name);
    if v_line.got < v_line.qty then
      perform stock_move(p_tenant, v_t.to_store, v_line.item_id, v_line.variant_id, v_line.got - v_line.qty, 'lost', null,
        'transfer_short', p_transfer, p_emp, 'Transfer ' || v_t.number || ' from ' || v_from_name || ': sent and did not arrive');
      v_short := v_short + 1;
    end if;
    update stock_transfer_lines set received_qty = v_line.got where id = v_line.id;
  end loop;
  update stock_transfers set status = 'received', closed_at = now(), closed_by = p_emp where id = p_transfer;
  return v_short;
end $fn$;

create or replace function stock_transfer_cancel(p_tenant uuid, p_emp uuid, p_transfer uuid) returns void
language plpgsql set search_path = public as $fn$
declare
  v_t stock_transfers%rowtype;
  v_line record;
begin
  if not coalesce(has_perm(p_emp, 'stock.adjust'), false) then raise exception 'forbidden'; end if;
  select * into v_t from stock_transfers where tenant_id = p_tenant and id = p_transfer and deleted_at is null for update;
  if not found then raise exception 'unknown-transfer'; end if;
  if not works_at(p_emp, v_t.from_store) then raise exception 'other-branch'; end if;
  if v_t.status <> 'sent' then raise exception 'not-on-its-way'; end if;
  for v_line in select item_id, variant_id from stock_transfer_lines where tenant_id = p_tenant and transfer_id = p_transfer
                 order by item_id, variant_id nulls first loop
    perform stock_level_for(p_tenant, v_t.from_store, v_line.item_id, v_line.variant_id);
  end loop;
  for v_line in select * from stock_transfer_lines where tenant_id = p_tenant and transfer_id = p_transfer
                 order by item_id, variant_id nulls first loop
    perform stock_move(p_tenant, v_t.from_store, v_line.item_id, v_line.variant_id, v_line.qty, 'transfer_in', nullif(v_line.unit_cost, 0),
      'transfer_back', p_transfer, p_emp, 'Transfer ' || v_t.number || ' called back');
  end loop;
  update stock_transfers set status = 'cancelled', closed_at = now(), closed_by = p_emp where id = p_transfer;
end $fn$;

create or replace function stock_request(p_tenant uuid, p_emp uuid, p_for uuid, p_from uuid, p_lines jsonb, p_note text) returns uuid
language plpgsql set search_path = public as $fn$
declare v_id uuid := gen_random_uuid();
begin
  if not coalesce(has_perm(p_emp, 'stock.receive') or has_perm(p_emp, 'stock.adjust'), false) then raise exception 'forbidden'; end if;
  if p_for is null or p_from is null then raise exception 'unknown-store'; end if;
  if p_for = p_from then raise exception 'same-branch'; end if;
  if (select count(*) from stores where tenant_id = p_tenant and id in (p_from, p_for) and deleted_at is null) <> 2 then raise exception 'unknown-store'; end if;
  if not works_at(p_emp, p_for) then raise exception 'other-branch'; end if;
  insert into stock_requests (id, tenant_id, number, for_store, from_store, note, employee_id)
    values (v_id, p_tenant, next_doc_number(p_tenant, 'request'), p_for, p_from, nullif(btrim(coalesce(p_note, '')), ''), p_emp);
  insert into stock_request_lines (tenant_id, request_id, item_id, variant_id, qty)
    select p_tenant, v_id, l.item, l.variant, l.qty from stock_lines_of(p_tenant, p_lines) l;
  return v_id;
end $fn$;

-- p_how: 'declined' by the branch that was asked, 'cancelled' by the one that asked
create or replace function stock_request_close(p_tenant uuid, p_emp uuid, p_request uuid, p_how text, p_why text) returns void
language plpgsql set search_path = public as $fn$
declare v_r stock_requests%rowtype;
begin
  if p_how is null or p_how not in ('declined', 'cancelled') then raise exception 'bad-answer'; end if;
  if not coalesce(has_perm(p_emp, 'stock.adjust') or (p_how = 'cancelled' and has_perm(p_emp, 'stock.receive')), false) then raise exception 'forbidden'; end if;
  select * into v_r from stock_requests where tenant_id = p_tenant and id = p_request and deleted_at is null for update;
  if not found then raise exception 'unknown-request'; end if;
  if not works_at(p_emp, case p_how when 'declined' then v_r.from_store else v_r.for_store end) then raise exception 'other-branch'; end if;
  if v_r.status <> 'open' then raise exception 'request-closed'; end if;
  update stock_requests set status = p_how, answer = nullif(btrim(coalesce(p_why, '')), ''), closed_at = now(), closed_by = p_emp where id = p_request;
end $fn$;

CREATE OR REPLACE FUNCTION public.purge_transactions(p_tenant uuid, p_emp uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_auth uuid; v_receipts bigint; v_tickets bigint; t text;
begin
  -- the caller is working in this restaurant, and is its owner
  if p_tenant is null or current_tenant_id() is distinct from p_tenant then raise exception 'forbidden'; end if;
  select e.auth_user_id into v_auth from employees e join roles r on r.tenant_id = e.tenant_id and r.id = e.role_id
    where e.id = p_emp and e.tenant_id = p_tenant and e.deleted_at is null and e.is_active and r.permissions ? '*';
  if not found then raise exception 'forbidden'; end if;
  select count(*) into v_receipts from receipts where tenant_id = p_tenant;
  select count(*) into v_tickets from tickets where tenant_id = p_tenant;
  perform set_config('app.purge_tenant', p_tenant::text, true);
  foreach t in array array[
    'invoice_payments','invoice_lines','invoices',
    'stock_request_lines','stock_requests','stock_transfer_lines','stock_transfers',
    'stock_count_lines','stock_counts',
    'delivery_lines','deliveries','purchase_order_lines','purchase_orders',
    'account_payment_lines','account_payments','account_bills',
    'credit_notes','deposit_payments','deposit_lines','deposits',
    'bookings','approvals','drawer_counts','stock_movements','payment_corrections','day_closes','cash_movements',
    'receipt_reviews','receipt_discounts','receipt_payments','receipt_line_taxes','receipt_line_modifiers',
    'receipt_lines','receipts','ticket_line_taxes','ticket_line_modifiers','ticket_lines','tickets',
    'timeclock_punches','shifts','sync_ops_applied']
  loop
    execute format('delete from %I where tenant_id = $1', t) using p_tenant;
  end loop;
  perform set_config('app.purge_tenant', '', true);
  -- a customer's points are what their receipts earned and used: none are left
  update customers set points = 0 where tenant_id = p_tenant and points <> 0;
  update pos_devices set last_receipt_seq = 0 where tenant_id = p_tenant;
  -- orders, deliveries, counts and transfers number from 1 again, as bills do
  delete from doc_counters where tenant_id = p_tenant;
  -- and each branch's invoices from where its series was set to start (0159)
  update invoice_series set next_no = start_no where tenant_id = p_tenant;
  -- the tills: a pull never says what was deleted, so the settings say when (0155)
  insert into pos_settings (tenant_id, data) values (p_tenant, jsonb_build_object('cleared', to_jsonb(clock_timestamp())))
    on conflict (tenant_id) do update set data = pos_settings.data || excluded.data;
  if v_auth is not null then
    insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
      values (v_auth, 'tenant.purge_transactions', p_tenant,
        jsonb_build_object('employee_id', p_emp, 'receipts', v_receipts, 'orders', v_tickets));
  end if;
  return jsonb_build_object('receipts', v_receipts, 'orders', v_tickets);
end $function$

;
