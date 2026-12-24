-- 0163_till_transfers_and_bulk_orders.sql — stock between branches on the till, and one supplier order for all branches
-- (docs/superpowers/specs/2026-12-23-many-branches-design.md, sections 8 and 9).
--
-- The till. 0161 gave the back office stock on its way and branches asking each other. The people who unpack the
-- boxes are at the till, so a till does the same now, asked of the server while it waits, as a delivery is (0092):
--
--   transfer.send, transfer.receive, transfer.cancel    what the back office's Transfers page does
--   transfer.ask, transfer.ask_close                    a branch asks another; it is declined, or taken back
--   till_other_stock(store, item)                       what the other branches hold of a product. How many, never cost.
--   till_transfers(store)                               a branch's transfers and requests, with their lines
--
--   Each is done once however often it is sent: the tablet makes the id of what is new, and one that was already
--   received, called back or closed answers `already`. Someone who may not does it with the word of someone who may
--   (`approved_by`), and the papers name who did it. Nothing of this is pulled: a till asks when its screen opens.
--
-- Head office. Each order to a supplier belongs to one branch (0074). A bulk order (B-0001) is the company's: its
-- lines say how many are for each branch. Sending it makes the orders that are received as any other:
--
--   deliver 'each'   the supplier delivers to every branch: one purchase order for each branch with something on it.
--   deliver 'one'    the supplier delivers all of it to one branch, which receives one purchase order with the
--                    totals, and then splits what arrived: one transfer to each branch, received there.
--
--   Written by a login that is not limited to branches (company_guard, 0160). Read by it, and by the branch all of it
--   is delivered to, whose manager does the splitting.
--
-- Source: next_doc_number and purge_transactions are 0161's, sync_push is 0157's, with the new kinds added; the four
-- moves of 0161 keep their names and arguments and call the `_as` functions here. Never edit after merge.

alter table doc_counters drop constraint if exists doc_counters_kind_check;
alter table doc_counters add constraint doc_counters_kind_check check (kind in ('po', 'delivery', 'count', 'transfer', 'request', 'bulk'));

create or replace function next_doc_number(p_tenant uuid, p_kind text) returns text
language plpgsql set search_path = public as $fn$
declare v_n integer;
begin
  insert into doc_counters (tenant_id, kind, next_no) values (p_tenant, p_kind, 2)
    on conflict (tenant_id, kind) do update set next_no = doc_counters.next_no + 1
    returning next_no - 1 into v_n;
  return (case p_kind when 'po' then 'PO-' when 'delivery' then 'D-' when 'transfer' then 'T-' when 'request' then 'R-' when 'bulk' then 'B-' else 'C-' end)
    || lpad(v_n::text, greatest(4, length(v_n::text)), '0');
end $fn$;

-- ---- one order for all branches ----
create table if not exists bulk_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  number text not null,
  supplier_id uuid not null,
  status text not null default 'draft' check (status in ('draft', 'sent', 'cancelled')),
  deliver text not null default 'each' check (deliver in ('each', 'one')),
  deliver_to uuid,
  expected_on date,
  note text,
  created_by uuid,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  unique (tenant_id, number),
  check ((deliver = 'one') = (deliver_to is not null)),
  foreign key (tenant_id, supplier_id) references suppliers (tenant_id, id),
  foreign key (tenant_id, deliver_to) references stores (tenant_id, id)
);
create table if not exists bulk_order_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  bulk_id uuid not null,
  item_id uuid not null,
  variant_id uuid,
  unit_cost bigint not null check (unit_cost >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  foreign key (tenant_id, bulk_id) references bulk_orders (tenant_id, id) on delete cascade
);
create unique index if not exists idx_bulk_order_lines_product on bulk_order_lines (tenant_id, bulk_id, item_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'));
-- how many of a line are for a branch: no row is none
create table if not exists bulk_order_splits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants (id) on delete cascade,
  line_id uuid not null,
  store_id uuid not null,
  qty integer not null check (qty > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  unique (tenant_id, line_id, store_id),
  foreign key (tenant_id, line_id) references bulk_order_lines (tenant_id, id) on delete cascade,
  foreign key (tenant_id, store_id) references stores (tenant_id, id) on delete cascade
);
do $do$
declare t text;
begin
  foreach t in array array['bulk_orders', 'bulk_order_lines', 'bulk_order_splits'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id())', t);
    execute format('drop trigger if exists trg_touch on %I', t);
    execute format('create trigger trg_touch before insert or update on %I for each row execute function touch_row()', t);
    execute format('create index if not exists idx_%s_tenant_seq on %I (tenant_id, server_seq)', t, t);
    execute format('drop trigger if exists trg_branch on %I', t);
    execute format('create trigger trg_branch before insert or update or delete on %I for each row
      when (coalesce(current_setting(''app.write_branches'', true), '''') <> '''') execute function company_guard()', t);
  end loop;
end $do$;
drop policy if exists branch_read on bulk_orders;
create policy branch_read on bulk_orders as restrictive for select
  using ((select branch_read()) is null or coalesce(deliver_to = any((select branch_read())::uuid[]), false));
drop policy if exists branch_read on bulk_order_lines;
create policy branch_read on bulk_order_lines as restrictive for select
  using ((select branch_read()) is null or exists (select 1 from bulk_orders b where b.id = bulk_id));
drop policy if exists branch_read on bulk_order_splits;
create policy branch_read on bulk_order_splits as restrictive for select
  using ((select branch_read()) is null or exists (select 1 from bulk_order_lines l where l.id = line_id));

-- what came of it
alter table purchase_orders add column if not exists bulk_id uuid;
alter table purchase_orders drop constraint if exists purchase_orders_bulk_fkey;
alter table purchase_orders add constraint purchase_orders_bulk_fkey foreign key (tenant_id, bulk_id) references bulk_orders (tenant_id, id);
create index if not exists idx_purchase_orders_bulk on purchase_orders (tenant_id, bulk_id) where bulk_id is not null;
alter table stock_transfers add column if not exists bulk_id uuid;
alter table stock_transfers drop constraint if exists stock_transfers_bulk_fkey;
alter table stock_transfers add constraint stock_transfers_bulk_fkey foreign key (tenant_id, bulk_id) references bulk_orders (tenant_id, id);
create index if not exists idx_stock_transfers_bulk on stock_transfers (tenant_id, bulk_id) where bulk_id is not null;

-- ---- the moves of 0161, under an id the caller made and with someone's word ----

-- may this person, or whoever gave their word for it (as may(), 0084, for a function that is not handed a payload)
create or replace function may_with(p_emp uuid, p_word uuid, variadic p_perms text[]) returns boolean
language sql stable set search_path = public as $fn$
  select coalesce(bool_or(has_perm(p_emp, x) or (p_word is not null and has_perm(p_word, x))), false) from unnest(p_perms) x
$fn$;

create or replace function stock_transfer_send_as(
  p_tenant uuid, p_emp uuid, p_word uuid, p_id uuid, p_from uuid, p_to uuid, p_lines jsonb, p_note text, p_request uuid, p_bulk uuid
) returns uuid
language plpgsql set search_path = public as $fn$
declare
  v_number text;
  v_to_name text;
  v_line record;
  v_level stock_levels%rowtype;
  v_out uuid;
  v_cost numeric;
  v_req stock_requests%rowtype;
begin
  if p_id is null then raise exception 'bad-payload'; end if;
  if not may_with(p_emp, p_word, 'stock.adjust') then raise exception 'forbidden'; end if;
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
  insert into stock_transfers (id, tenant_id, number, from_store, to_store, note, employee_id, status, bulk_id)
    values (p_id, p_tenant, v_number, p_from, p_to, nullif(btrim(coalesce(p_note, '')), ''), p_emp, 'sent', p_bulk);
  for v_line in select * from stock_lines_of(p_tenant, p_lines) loop
    v_out := stock_move(p_tenant, p_from, v_line.item, v_line.variant, -v_line.qty, 'transfer_out', null, 'transfer', p_id, p_emp,
      'Transfer ' || v_number || ' to ' || v_to_name);
    select unit_cost into v_cost from stock_movements where id = v_out;
    insert into stock_transfer_lines (tenant_id, transfer_id, item_id, variant_id, qty, unit_cost)
      values (p_tenant, p_id, v_line.item, v_line.variant, v_line.qty, v_cost);
  end loop;
  if p_request is not null then
    update stock_requests set status = 'sent', transfer_id = p_id, closed_at = now(), closed_by = p_emp where id = p_request;
  end if;
  return p_id;
end $fn$;

create or replace function stock_transfer_send(
  p_tenant uuid, p_emp uuid, p_from uuid, p_to uuid, p_lines jsonb, p_note text, p_request uuid
) returns uuid
language sql set search_path = public as $fn$
  select stock_transfer_send_as(p_tenant, p_emp, null, gen_random_uuid(), p_from, p_to, p_lines, p_note, p_request, null)
$fn$;

-- p_got: [{"line": <line id>, "qty": <what arrived, in thousandths>}]. A line left out arrived whole.
create or replace function stock_transfer_receive_as(p_tenant uuid, p_emp uuid, p_word uuid, p_transfer uuid, p_got jsonb) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_t stock_transfers%rowtype;
  v_from_name text;
  v_line record;
  v_short integer := 0;
begin
  if not may_with(p_emp, p_word, 'stock.receive', 'stock.adjust') then raise exception 'forbidden'; end if;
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

create or replace function stock_transfer_receive(p_tenant uuid, p_emp uuid, p_transfer uuid, p_got jsonb) returns integer
language sql set search_path = public as $fn$ select stock_transfer_receive_as(p_tenant, p_emp, null, p_transfer, p_got) $fn$;

create or replace function stock_transfer_cancel_as(p_tenant uuid, p_emp uuid, p_word uuid, p_transfer uuid) returns void
language plpgsql set search_path = public as $fn$
declare
  v_t stock_transfers%rowtype;
  v_line record;
begin
  if not may_with(p_emp, p_word, 'stock.adjust') then raise exception 'forbidden'; end if;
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

create or replace function stock_transfer_cancel(p_tenant uuid, p_emp uuid, p_transfer uuid) returns void
language sql set search_path = public as $fn$ select stock_transfer_cancel_as(p_tenant, p_emp, null, p_transfer) $fn$;

create or replace function stock_request_as(p_tenant uuid, p_emp uuid, p_word uuid, p_id uuid, p_for uuid, p_from uuid, p_lines jsonb, p_note text) returns uuid
language plpgsql set search_path = public as $fn$
begin
  if p_id is null then raise exception 'bad-payload'; end if;
  if not may_with(p_emp, p_word, 'stock.receive', 'stock.adjust') then raise exception 'forbidden'; end if;
  if p_for is null or p_from is null then raise exception 'unknown-store'; end if;
  if p_for = p_from then raise exception 'same-branch'; end if;
  if (select count(*) from stores where tenant_id = p_tenant and id in (p_from, p_for) and deleted_at is null) <> 2 then raise exception 'unknown-store'; end if;
  if not works_at(p_emp, p_for) then raise exception 'other-branch'; end if;
  insert into stock_requests (id, tenant_id, number, for_store, from_store, note, employee_id)
    values (p_id, p_tenant, next_doc_number(p_tenant, 'request'), p_for, p_from, nullif(btrim(coalesce(p_note, '')), ''), p_emp);
  insert into stock_request_lines (tenant_id, request_id, item_id, variant_id, qty)
    select p_tenant, p_id, l.item, l.variant, l.qty from stock_lines_of(p_tenant, p_lines) l;
  return p_id;
end $fn$;

create or replace function stock_request(p_tenant uuid, p_emp uuid, p_for uuid, p_from uuid, p_lines jsonb, p_note text) returns uuid
language sql set search_path = public as $fn$ select stock_request_as(p_tenant, p_emp, null, gen_random_uuid(), p_for, p_from, p_lines, p_note) $fn$;

-- p_how: 'declined' by the branch that was asked, 'cancelled' by the one that asked
create or replace function stock_request_close_as(p_tenant uuid, p_emp uuid, p_word uuid, p_request uuid, p_how text, p_why text) returns void
language plpgsql set search_path = public as $fn$
declare v_r stock_requests%rowtype;
begin
  if p_how is null or p_how not in ('declined', 'cancelled') then raise exception 'bad-answer'; end if;
  if not (may_with(p_emp, p_word, 'stock.adjust') or (p_how = 'cancelled' and may_with(p_emp, p_word, 'stock.receive'))) then raise exception 'forbidden'; end if;
  select * into v_r from stock_requests where tenant_id = p_tenant and id = p_request and deleted_at is null for update;
  if not found then raise exception 'unknown-request'; end if;
  if not works_at(p_emp, case p_how when 'declined' then v_r.from_store else v_r.for_store end) then raise exception 'other-branch'; end if;
  if v_r.status <> 'open' then raise exception 'request-closed'; end if;
  update stock_requests set status = p_how, answer = nullif(btrim(coalesce(p_why, '')), ''), closed_at = now(), closed_by = p_emp where id = p_request;
end $fn$;

create or replace function stock_request_close(p_tenant uuid, p_emp uuid, p_request uuid, p_how text, p_why text) returns void
language sql set search_path = public as $fn$ select stock_request_close_as(p_tenant, p_emp, null, p_request, p_how, p_why) $fn$;

-- ---- what a till asks ----

-- What the other branches hold of one product: every other branch, in the company's order, with a figure for each
-- line that is not nothing. A till reads all of the company's branches (0160 limits logins, not tills).
create or replace function till_other_stock(p_store uuid, p_item uuid) returns jsonb
language sql stable set search_path = public as $fn$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'address', s.address, 'phone', s.phone,
           'levels', (select coalesce(jsonb_agg(jsonb_build_object('variant_id', b.variant_id, 'qty', b.qty) order by b.variant_id nulls first), '[]'::jsonb)
                        from branch_stock(array[p_item]) b
                        left join item_variants v on v.tenant_id = s.tenant_id and v.id = b.variant_id
                       where b.store_id = s.id and b.qty <> 0 and v.deleted_at is null))
         order by s.created_at, s.id), '[]'::jsonb)
    from stores s
   where s.tenant_id = current_tenant_id() and s.deleted_at is null and s.id <> p_store
$fn$;

-- A branch's papers with the others: what is on its way in or out and what is asked, and what was closed in the last
-- 14 days. Names travel with the lines, since a product can be gone from the till by then.
create or replace function till_transfers(p_store uuid) returns jsonb
language sql stable set search_path = public as $fn$
  with t as (
    select * from stock_transfers
     where tenant_id = current_tenant_id() and deleted_at is null and (from_store = p_store or to_store = p_store)
       and (status = 'sent' or coalesce(closed_at, created_at) > now() - interval '14 days')
     order by (status = 'sent') desc, created_at desc limit 200
  ), r as (
    select * from stock_requests
     where tenant_id = current_tenant_id() and deleted_at is null and (from_store = p_store or for_store = p_store)
       and (status = 'open' or closed_at > now() - interval '14 days')
     order by (status = 'open') desc, created_at desc limit 200
  )
  select jsonb_build_object(
    'branches', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'address', address, 'phone', phone) order by created_at, id), '[]'::jsonb)
                   from stores where tenant_id = current_tenant_id() and deleted_at is null),
    'transfers', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number, 'status', t.status, 'from_store', t.from_store, 'to_store', t.to_store,
                     'from_name', f.name, 'to_name', o.name, 'note', t.note, 'at', t.created_at, 'by', e.name, 'closed_at', t.closed_at,
                     'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'variant_id', l.variant_id, 'name', i.name, 'variant', v.name,
                                       'qty', l.qty, 'received', l.received_qty) order by lower(i.name), v.name, l.id), '[]'::jsonb)
                                 from stock_transfer_lines l
                                 join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
                                 left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
                                where l.tenant_id = t.tenant_id and l.transfer_id = t.id)) order by t.created_at desc, t.id), '[]'::jsonb)
                    from t join stores f on f.tenant_id = t.tenant_id and f.id = t.from_store join stores o on o.tenant_id = t.tenant_id and o.id = t.to_store
                    left join employees e on e.tenant_id = t.tenant_id and e.id = t.employee_id),
    'requests', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'status', r.status, 'for_store', r.for_store, 'from_store', r.from_store,
                     'for_name', f.name, 'from_name', o.name, 'note', r.note, 'answer', r.answer, 'at', r.created_at, 'by', e.name, 'transfer_id', r.transfer_id, 'closed_at', r.closed_at,
                     'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'variant_id', l.variant_id, 'name', i.name, 'variant', v.name,
                                       'qty', l.qty) order by lower(i.name), v.name, l.id), '[]'::jsonb)
                                 from stock_request_lines l
                                 join items i on i.tenant_id = l.tenant_id and i.id = l.item_id
                                 left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
                                where l.tenant_id = r.tenant_id and l.request_id = r.id)) order by r.created_at desc, r.id), '[]'::jsonb)
                    from r join stores f on f.tenant_id = r.tenant_id and f.id = r.for_store join stores o on o.tenant_id = r.tenant_id and o.id = r.from_store
                    left join employees e on e.tenant_id = r.tenant_id and e.id = r.employee_id))
$fn$;

-- ---- what a till sends ----

-- a payload's approved_by, when it is one
create or replace function word_of(p jsonb) returns uuid
language plpgsql immutable as $fn$
begin
  return nullif(p->>'approved_by', '')::uuid;
exception when others then
  return null;
end $fn$;

-- a till's lines ({item_id, variant_id, qty}) as the moves take them ({item, variant, qty})
create or replace function transfer_lines_of(p jsonb) returns jsonb
language plpgsql immutable as $fn$
begin
  if p->'lines' is null or jsonb_typeof(p->'lines') <> 'array' then raise exception 'bad-payload'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('item', (x->>'item_id')::uuid, 'variant', nullif(x->>'variant_id', '')::uuid, 'qty', (x->>'qty')::integer)), '[]'::jsonb)
            from jsonb_array_elements(p->'lines') x);
exception when others then
  raise exception 'bad-payload';
end $fn$;

create or replace function push_transfer_send(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_id uuid; v_from uuid; v_to uuid; v_request uuid; v_number text;
begin
  begin
    v_id := (p->>'id')::uuid;
    v_from := (p->>'store_id')::uuid;
    v_to := (p->>'to_store_id')::uuid;
    v_request := nullif(p->>'request_id', '')::uuid;
  exception when others then
    raise exception 'bad-payload';
  end;
  if v_id is null or v_from is null or v_to is null then raise exception 'bad-payload'; end if;
  if not may(p_emp, p, 'stock.adjust') then raise exception 'forbidden'; end if;
  -- two sends of one transfer wait their turn here, so the second sees the first
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select number into v_number from stock_transfers where tenant_id = p_tenant and id = v_id;
  if found then return jsonb_build_object('id', v_id, 'number', v_number, 'already', true); end if;
  begin
    perform stock_transfer_send_as(p_tenant, p_emp, word_of(p), v_id, v_from, v_to, transfer_lines_of(p), left(p->>'note', 200), v_request, null);
  exception when raise_exception then
    -- which product is short is on the end of it, and a till is answered with a code
    if sqlerrm like 'not-enough-stock:%' then raise exception 'not-enough-stock'; end if;
    raise;
  end;
  select number into v_number from stock_transfers where id = v_id;
  return jsonb_build_object('id', v_id, 'number', v_number, 'already', false);
end $fn$;

create or replace function push_transfer_receive(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_id uuid; v_got jsonb; v_status text; v_short integer;
begin
  begin
    v_id := (p->>'id')::uuid;
    select coalesce(jsonb_agg(jsonb_build_object('line', (x->>'line_id')::uuid, 'qty', (x->>'qty')::integer)), '[]'::jsonb) into v_got
      from jsonb_array_elements(coalesce(p->'lines', '[]'::jsonb)) x;
  exception when others then
    raise exception 'bad-payload';
  end;
  if v_id is null then raise exception 'bad-payload'; end if;
  if not (may(p_emp, p, 'stock.receive') or may(p_emp, p, 'stock.adjust')) then raise exception 'forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select status into v_status from stock_transfers where tenant_id = p_tenant and id = v_id;
  if v_status = 'received' then return jsonb_build_object('id', v_id, 'already', true); end if;
  v_short := stock_transfer_receive_as(p_tenant, p_emp, word_of(p), v_id, v_got);
  return jsonb_build_object('id', v_id, 'short', v_short, 'already', false);
end $fn$;

create or replace function push_transfer_cancel(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_id uuid; v_status text;
begin
  begin
    v_id := (p->>'id')::uuid;
  exception when others then
    raise exception 'bad-payload';
  end;
  if v_id is null then raise exception 'bad-payload'; end if;
  if not may(p_emp, p, 'stock.adjust') then raise exception 'forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select status into v_status from stock_transfers where tenant_id = p_tenant and id = v_id;
  if v_status = 'cancelled' then return jsonb_build_object('id', v_id, 'already', true); end if;
  perform stock_transfer_cancel_as(p_tenant, p_emp, word_of(p), v_id);
  return jsonb_build_object('id', v_id, 'already', false);
end $fn$;

create or replace function push_transfer_ask(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_id uuid; v_for uuid; v_from uuid; v_number text;
begin
  begin
    v_id := (p->>'id')::uuid;
    v_for := (p->>'store_id')::uuid;
    v_from := (p->>'from_store_id')::uuid;
  exception when others then
    raise exception 'bad-payload';
  end;
  if v_id is null or v_for is null or v_from is null then raise exception 'bad-payload'; end if;
  if not (may(p_emp, p, 'stock.receive') or may(p_emp, p, 'stock.adjust')) then raise exception 'forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select number into v_number from stock_requests where tenant_id = p_tenant and id = v_id;
  if found then return jsonb_build_object('id', v_id, 'number', v_number, 'already', true); end if;
  perform stock_request_as(p_tenant, p_emp, word_of(p), v_id, v_for, v_from, transfer_lines_of(p), left(p->>'note', 200));
  select number into v_number from stock_requests where id = v_id;
  return jsonb_build_object('id', v_id, 'number', v_number, 'already', false);
end $fn$;

create or replace function push_transfer_ask_close(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_id uuid; v_status text; v_how text := p->>'how';
begin
  begin
    v_id := (p->>'id')::uuid;
  exception when others then
    raise exception 'bad-payload';
  end;
  if v_id is null or v_how is null or v_how not in ('declined', 'cancelled') then raise exception 'bad-payload'; end if;
  if not (may(p_emp, p, 'stock.adjust') or (v_how = 'cancelled' and may(p_emp, p, 'stock.receive'))) then raise exception 'forbidden'; end if;
  perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
  select status into v_status from stock_requests where tenant_id = p_tenant and id = v_id;
  if v_status = v_how then return jsonb_build_object('id', v_id, 'already', true); end if;
  perform stock_request_close_as(p_tenant, p_emp, word_of(p), v_id, v_how, left(p->>'why', 200));
  return jsonb_build_object('id', v_id, 'already', false);
end $fn$;

-- ---- a bulk order, from a draft to its branches ----

-- it is the company's: a login limited to some branches neither writes nor sends one (its rows are guarded as well)
create or replace function bulk_may(p_emp uuid) returns void
language plpgsql stable set search_path = public as $fn$
begin
  if not coalesce(has_perm(p_emp, 'stock.receive'), false) then raise exception 'forbidden'; end if;
  if employee_branches(p_emp) is not null then raise exception 'company-only'; end if;
end $fn$;

-- p_lines: [{"item_id", "variant_id", "unit_cost", "at": {"<branch>": <thousandths>, …}}]
create or replace function bulk_save(
  p_tenant uuid, p_emp uuid, p_id uuid, p_supplier uuid, p_deliver text, p_deliver_to uuid, p_expected date, p_note text, p_lines jsonb
) returns jsonb
language plpgsql set search_path = public as $fn$
declare
  v_id uuid := p_id;
  v_number text;
  v_status text;
  v_line uuid;
  v_to uuid := case when p_deliver = 'one' then p_deliver_to end;
  r record;
begin
  perform bulk_may(p_emp);
  if p_deliver is null or p_deliver not in ('each', 'one') then raise exception 'bad-line'; end if;
  if not exists (select 1 from suppliers where tenant_id = p_tenant and id = p_supplier and deleted_at is null) then raise exception 'unknown-supplier'; end if;
  if p_deliver = 'one' and not exists (select 1 from stores where tenant_id = p_tenant and id = v_to and deleted_at is null) then raise exception 'unknown-store'; end if;
  if v_id is null then
    v_number := next_doc_number(p_tenant, 'bulk');
    insert into bulk_orders (tenant_id, number, supplier_id, deliver, deliver_to, expected_on, note, created_by)
      values (p_tenant, v_number, p_supplier, p_deliver, v_to, p_expected, nullif(btrim(coalesce(p_note, '')), ''), p_emp) returning id into v_id;
  else
    select status, number into v_status, v_number from bulk_orders where tenant_id = p_tenant and id = v_id and deleted_at is null for update;
    if not found then raise exception 'unknown-order'; end if;
    if v_status <> 'draft' then raise exception 'not-draft'; end if;
    update bulk_orders set supplier_id = p_supplier, deliver = p_deliver, deliver_to = v_to, expected_on = p_expected,
           note = nullif(btrim(coalesce(p_note, '')), '') where id = v_id;
    delete from bulk_order_lines where tenant_id = p_tenant and bulk_id = v_id;
  end if;
  for r in select (x->>'item_id')::uuid as item, nullif(x->>'variant_id', '')::uuid as variant, (x->>'unit_cost')::bigint as cost, coalesce(x->'at', '{}'::jsonb) as at
             from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x loop
    if r.item is null or r.cost is null or r.cost < 0 then raise exception 'bad-line'; end if;
    if exists (select 1 from jsonb_each_text(r.at) a where a.value::numeric < 0) then raise exception 'bad-line'; end if;
    if exists (select 1 from bulk_order_lines where tenant_id = p_tenant and bulk_id = v_id and item_id = r.item and variant_id is not distinct from r.variant) then
      raise exception 'bad-line';
    end if;
    perform stock_line_ok(p_tenant, r.item, r.variant);
    insert into bulk_order_lines (tenant_id, bulk_id, item_id, variant_id, unit_cost) values (p_tenant, v_id, r.item, r.variant, r.cost) returning id into v_line;
    if exists (select 1 from jsonb_each_text(r.at) a left join stores s on s.tenant_id = p_tenant and s.id = a.key::uuid and s.deleted_at is null
                where a.value::int > 0 and s.id is null) then raise exception 'unknown-store'; end if;
    insert into bulk_order_splits (tenant_id, line_id, store_id, qty)
      select p_tenant, v_line, a.key::uuid, a.value::int from jsonb_each_text(r.at) a where a.value::int > 0;
  end loop;
  return jsonb_build_object('id', v_id, 'number', v_number);
end $fn$;

-- Adds, for every branch, what it is low on of this supplier's: at or below its reorder level once what is already
-- coming to it is counted. What the order says of a branch already is left as it was typed.
create or replace function bulk_fill_low(p_tenant uuid, p_emp uuid, p_id uuid) returns integer
language plpgsql set search_path = public as $fn$
declare v_status text; v_supplier uuid; v_line uuid; v_n integer := 0; r record;
begin
  perform bulk_may(p_emp);
  select status, supplier_id into v_status, v_supplier from bulk_orders where tenant_id = p_tenant and id = p_id and deleted_at is null for update;
  if not found then raise exception 'unknown-order'; end if;
  if v_status <> 'draft' then raise exception 'not-draft'; end if;
  for r in
    select n.store_id, n.item_id, n.variant_id, coalesce(nullif(n.reorder_qty, 0), greatest(n.reorder_point - n.qty - n.coming, 1000)) as qty,
           greatest(coalesce(v.cost, i.cost, 0), 0) as cost
      from restock_lines() n
      join items i on i.tenant_id = p_tenant and i.id = n.item_id and i.supplier_id = v_supplier
      left join categories c on c.tenant_id = i.tenant_id and c.id = i.category_id
      left join item_variants v on v.tenant_id = p_tenant and v.id = n.variant_id
     where n.reorder_point is not null and n.qty + n.coming <= n.reorder_point and (i.track_stock or coalesce(c.is_stock, false))
       -- a line left from before the product had sizes is not one that can be ordered
       and (n.variant_id is not null or not exists (select 1 from item_variants x where x.tenant_id = p_tenant and x.item_id = n.item_id and x.deleted_at is null))
     order by n.item_id, n.variant_id nulls first, n.store_id
  loop
    select id into v_line from bulk_order_lines where tenant_id = p_tenant and bulk_id = p_id and item_id = r.item_id and variant_id is not distinct from r.variant_id;
    if not found then
      insert into bulk_order_lines (tenant_id, bulk_id, item_id, variant_id, unit_cost) values (p_tenant, p_id, r.item_id, r.variant_id, r.cost) returning id into v_line;
    end if;
    insert into bulk_order_splits (tenant_id, line_id, store_id, qty) values (p_tenant, v_line, r.store_id, r.qty)
      on conflict (tenant_id, line_id, store_id) do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $fn$;

-- Sent: the orders that are received. How many it made.
create or replace function bulk_send(p_tenant uuid, p_emp uuid, p_id uuid) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_b bulk_orders%rowtype;
  v_store uuid;
  v_order uuid;
  v_n integer := 0;
begin
  perform bulk_may(p_emp);
  select * into v_b from bulk_orders where tenant_id = p_tenant and id = p_id and deleted_at is null for update;
  if not found then raise exception 'unknown-order'; end if;
  if v_b.status <> 'draft' then raise exception 'not-draft'; end if;
  if exists (select 1 from bulk_order_lines l join bulk_order_splits p on p.tenant_id = l.tenant_id and p.line_id = l.id
               join stores s on s.tenant_id = p.tenant_id and s.id = p.store_id
              where l.tenant_id = p_tenant and l.bulk_id = p_id and s.deleted_at is not null) then raise exception 'unknown-store'; end if;
  for v_store in
    select x.store_id from (
      select distinct case when v_b.deliver = 'one' then v_b.deliver_to else p.store_id end as store_id
        from bulk_order_lines l join bulk_order_splits p on p.tenant_id = l.tenant_id and p.line_id = l.id
       where l.tenant_id = p_tenant and l.bulk_id = p_id) x
      join stores s on s.tenant_id = p_tenant and s.id = x.store_id order by s.created_at, s.id
  loop
    v_order := (po_save(p_tenant, p_emp, null, v_store, v_b.supplier_id, v_b.expected_on, v_b.note, (
      select jsonb_agg(jsonb_build_object('item_id', q.item_id, 'variant_id', q.variant_id, 'qty', q.qty, 'unit_cost', q.unit_cost)) from (
        select l.item_id, l.variant_id, l.unit_cost, sum(p.qty)::int as qty
          from bulk_order_lines l join bulk_order_splits p on p.tenant_id = l.tenant_id and p.line_id = l.id
         where l.tenant_id = p_tenant and l.bulk_id = p_id and (v_b.deliver = 'one' or p.store_id = v_store)
         group by l.item_id, l.variant_id, l.unit_cost) q))->>'id')::uuid;
    update purchase_orders set bulk_id = p_id where tenant_id = p_tenant and id = v_order;
    perform po_send(p_tenant, v_order);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'no-lines'; end if;
  -- a product nobody ordered any of stays a draft's business
  delete from bulk_order_lines l where l.tenant_id = p_tenant and l.bulk_id = p_id
     and not exists (select 1 from bulk_order_splits p where p.tenant_id = p_tenant and p.line_id = l.id);
  update bulk_orders set status = 'sent', sent_at = now() where id = p_id;
  return v_n;
end $fn$;

-- Cancelled while nothing of it has arrived anywhere. Once something has, each branch's order is closed or cancelled on its own.
create or replace function bulk_cancel(p_tenant uuid, p_emp uuid, p_id uuid) returns void
language plpgsql set search_path = public as $fn$
declare v_status text; r record;
begin
  perform bulk_may(p_emp);
  select status into v_status from bulk_orders where tenant_id = p_tenant and id = p_id and deleted_at is null for update;
  if not found then raise exception 'unknown-order'; end if;
  if v_status = 'cancelled' then raise exception 'not-open'; end if;
  for r in select id from purchase_orders where tenant_id = p_tenant and bulk_id = p_id and deleted_at is null and status <> 'cancelled' order by id loop
    perform po_cancel(p_tenant, r.id);
  end loop;
  update bulk_orders set status = 'cancelled' where id = p_id;
end $fn$;

-- What arrived at the one branch, sent on to the others: a transfer to each. By whoever may send stock from there.
-- p_lines: [{"store", "item", "variant", "qty"}]. p_seen: how many transfers the page showed, so that pressing twice,
-- or two people splitting at once, does not send it all twice.
create or replace function bulk_split(p_tenant uuid, p_emp uuid, p_id uuid, p_lines jsonb, p_seen integer) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_b bulk_orders%rowtype;
  v_store uuid;
  v_n integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  select * into v_b from bulk_orders where tenant_id = p_tenant and id = p_id and deleted_at is null;
  if not found then raise exception 'unknown-order'; end if;
  if v_b.deliver <> 'one' or v_b.status <> 'sent' then raise exception 'not-open'; end if;
  if (select count(*) from stock_transfers where tenant_id = p_tenant and bulk_id = p_id) <> coalesce(p_seen, -1) then raise exception 'split-changed'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'no-lines'; end if;
  if exists (select 1 from jsonb_to_recordset(p_lines) as l(store uuid, item uuid, variant uuid, qty int)
              where not exists (select 1 from bulk_order_lines b where b.tenant_id = p_tenant and b.bulk_id = p_id and b.item_id = l.item and b.variant_id is not distinct from l.variant)) then
    raise exception 'unknown-line';
  end if;
  for v_store in select distinct l.store from jsonb_to_recordset(p_lines) as l(store uuid, qty int) where l.qty > 0 order by 1 loop
    perform stock_transfer_send_as(p_tenant, p_emp, null, gen_random_uuid(), v_b.deliver_to, v_store,
      (select jsonb_agg(jsonb_build_object('item', l.item, 'variant', l.variant, 'qty', l.qty))
         from jsonb_to_recordset(p_lines) as l(store uuid, item uuid, variant uuid, qty int) where l.store = v_store and l.qty > 0),
      'From order ' || v_b.number, null, p_id);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'no-lines'; end if;
  return v_n;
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
    'bulk_order_splits','bulk_order_lines','bulk_orders',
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

CREATE OR REPLACE FUNCTION public.sync_push(p_employee_id uuid, p_ops jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  tenant uuid;
  n int;
  i int;
  j int;
  op jsonb;
  rop jsonb;
  v_op_id uuid;
  v_type text;
  v_logtype text;
  v_stored jsonb;
  v_data jsonb;
  v_code text;
  v_envelope jsonb;
  v_emp uuid;
  v_payload jsonb;
  v_appr uuid;
  -- 0157: when the business went live from being set up, and the kinds of change that were rung up
  -- (db/tests/fixtures/go-live/rung-up.json): one of those made before then is dropped
  v_live timestamptz;
  v_at timestamptz;
  v_drop boolean;
  rung text[] := array[
    'ticket.create','ticket.add_line','ticket.edit_line','ticket.void_line','ticket.send','ticket.stage',
    'ticket.place_lines','ticket.split_line','ticket.merge','ticket.move_lines','ticket.update_meta','ticket.cancel',
    'receipt.create','refund.create','payment.correct','shift.open','shift.close','day.close',
    'drawer.count','cash.move','timeclock.punch','kitchen.mark','booking.upsert','request.answer',
    'deposit.create','deposit.pay','deposit.cancel','deposit.give_back','account.pay'];
  res jsonb := '[]'::jsonb;
  codes text[] := array[
    'bad-op-id','bad-payload','unknown-op','bad-store','bad-ticket',
    'ticket-closed','bad-line','bad-item','bad-variant','bad-modifier',
    'bad-dining','bad-discount','bad-payment','bad-change','bad-totals',
    'bad-device','bad-receipt','bad-qty','overpayment','lines-required',
    'empty-ticket','already-refunded','forbidden','conflict',
    -- a shop's return policy (0109)
    'refund-policy',
    -- a shop's promotions (0110)
    'below-cost','not-lower','on-promotion','not-active','no-cost','pick-variant',
    'bad-rounding','approval-required','paid-line',
    'unknown-item','unknown-variant',
    'bad-employee','bad-shift','shift-closed',
    -- an item made or changed from a till (0084)
    'name-required','bad-category','barcode-taken','sku-taken','open-price-not-here',
    -- a premium feature asked of a restaurant whose plan does not carry it (0085)
    'not-premium',
    -- a category, and stock, changed from a till (0087)
    'has-items','bad-reason','not-counted','pick-variant','not-enough-stock',
    -- a tablet's first-run set-up (0089)
    'too-many','room-exists','name-taken','bad-address','bad-printer','bad-role','bad-pin','unknown-staff',
    -- a till's answer to what the back office asked of it (0091)
    'bad-request',
    -- a shop's stock tools on its till (0092)
    'unknown-supplier','unknown-store','unknown-order','not-draft','no-lines','already-received','not-open','not-part',
    'bad-delivery','nothing-received','unknown-line','bad-scope','nothing-to-count','bad-uncounted','bad-quantity',
    -- stock between branches, from a till (0163)
    'same-branch','other-branch','unknown-transfer','not-on-its-way','unknown-request','request-closed','request-other-branch',
    -- taxes and the fuller product sheet from a till (0094)
    'bad-rate','bad-tax',
    -- roles, staff and discounts from a till (0095)
    'owner-role','role-in-use','has-login','bad-value',
    -- add-ons and settings from a till (0096)
    'bad-limits','bad-group',
    -- a product's variants from a till (0097)
    'bad-options','too-many-variants','has-stock',
    -- an item made of others, from a till (0112)
    'bad-part','part-has-parts','is-a-part',
    -- a shop's deposits (0113)
    'not-entitled','bad-deposit',
    -- a shop's customer accounts (0114)
    'bad-account',
    -- MRA e-invoicing: a payment not corrected on a live client (0116), what a till sent the MRA (0132)
    'mra-no-correction','bad-mra-record','mra-record-fixed',
    -- how a shop's product is sold: a change of unit refused while it holds stock (0131)
    'unit-has-stock',
    -- a business in the cloud going live from its till (0157)
    'already-live','client-offline'];
begin
  tenant := current_tenant_id();
  if tenant is null then raise exception 'no-tenant-context'; end if;
  if not exists (select 1 from employees where id = p_employee_id and deleted_at is null and is_active) then
    raise exception 'unknown-employee';
  end if;
  if jsonb_typeof(p_ops) <> 'array' then raise exception 'bad-batch'; end if;
  -- Whether the login pushing may vouch for staff: it may set up tills, so
  -- its word is taken for who did each thing and who approved it. The
  -- functions that store a refund and a bill ask this (0082): a refund or a
  -- discount the roles do not allow is stored and flagged when it comes from
  -- such a login, and refused, as it always was, from any other.
  perform set_config('app.till_vouched', case when has_perm(p_employee_id, 'settings.device') then '1' else '' end, true);
  -- 0157: since when the business is live, as Go live wrote it (ms)
  select to_timestamp((data->>'live')::numeric / 1000) into v_live
    from pos_settings where tenant_id = tenant and data->>'live' ~ '^[0-9]{1,15}$';
  n := jsonb_array_length(p_ops);
  for i in 0..n - 1 loop
    op := p_ops->i;
    begin
      begin
        v_op_id := (op->>'op_id')::uuid;
      exception when others then
        res := res || jsonb_build_object('op_id', op->>'op_id', 'status', 'rejected', 'code', 'bad-op-id');
        continue;
      end;
      if v_op_id is null then
        res := res || jsonb_build_object('op_id', op->>'op_id', 'status', 'rejected', 'code', 'bad-op-id');
        continue;
      end if;
      v_type := op->>'type';
      v_logtype := coalesce(v_type, 'unknown');
      select result into v_stored from sync_ops_applied where op_id = v_op_id;
      if found then
        res := res || (v_stored || jsonb_build_object('replayed', true));
        continue;
      end if;
      begin
        -- Who did it. The op names the member of staff who was signed in at
        -- the till with their PIN. An op that names nobody (a till with no
        -- staff PINs, or an older build) is the signed-in login's own.
        -- The login vouches for its staff only if it is allowed to set up
        -- tills; otherwise the op stays the login's own, so a lesser login
        -- cannot borrow someone else's permissions. Nothing is rejected for
        -- that: a sale must not be lost over who rang it up.
        v_emp := p_employee_id;
        if op->>'employee_id' is not null and has_perm(p_employee_id, 'settings.device') then
          begin
            v_emp := (op->>'employee_id')::uuid;
          exception when others then
            raise exception 'bad-employee';
          end;
          -- switched off or removed since is fine (the sale happened); an id
          -- that was never this restaurant's is not
          if not exists (select 1 from employees where id = v_emp and tenant_id = tenant) then
            raise exception 'bad-employee';
          end if;
        end if;
        -- Who approved it. When the person at the till may not do something,
        -- someone who may enters their own PIN there, and the op names them
        -- in its payload as approved_by. The same rule as for employee_id:
        -- it counts only from a login allowed to set up tills. From any other
        -- login it is dropped, and the op stands or falls on who sent it.
        v_payload := op->'payload';
        v_appr := null;
        if v_payload ? 'approved_by' then
          if has_perm(p_employee_id, 'settings.device') then
            begin
              v_appr := nullif(v_payload->>'approved_by', '')::uuid;
            exception when others then
              raise exception 'bad-employee';
            end;
            if v_appr is not null and not exists (select 1 from employees where id = v_appr and tenant_id = tenant) then
              raise exception 'bad-employee';
            end if;
          else
            v_payload := v_payload - 'approved_by';
          end if;
        end if;
        -- A discount that needs a manager names who approved it inside the
        -- discount itself. The same rule holds there (0082): from a login
        -- that may not set up tills it is dropped, and the discount stands
        -- or falls on who sent it.
        if jsonb_typeof(v_payload->'discounts') = 'array' and not has_perm(p_employee_id, 'settings.device') then
          v_payload := jsonb_set(v_payload, '{discounts}', (
            select coalesce(jsonb_agg(case when jsonb_typeof(x.d) = 'object' then x.d - 'approved_by' else x.d end order by x.n), '[]'::jsonb)
              from jsonb_array_elements(v_payload->'discounts') with ordinality as x(d, n)));
        end if;
        -- 0157: a change rung up before the business went live, sent by a till that was off at Go live:
        -- answered, so it leaves the till's queue, and not taken. A change that does not say when it was
        -- made is taken as before. When it was made is the till's clock; how far that clock is off is
        -- told by the till's clock as it sent it (sent), so a till an hour slow or fast is read right.
        v_drop := false;
        if v_live is not null and v_type = any (rung) and op ? 'at' then
          begin
            v_at := to_timestamp((op->>'at')::numeric / 1000);
          exception when others then
            v_at := null;
          end;
          if v_at is not null and op ? 'sent' then
            begin
              v_at := coalesce(v_at + (clock_timestamp() - to_timestamp((op->>'sent')::numeric / 1000)), v_at);
            exception when others then
              null;
            end;
          end if;
          v_drop := v_at is not null and v_at < v_live;
        end if;
        if v_drop then
          v_data := jsonb_build_object('dropped', 'before-go-live');
          v_appr := null;
        else
        case v_type
          when 'ticket.create' then v_data := push_ticket_create(tenant, v_emp, v_payload);
          when 'ticket.add_line' then v_data := push_ticket_add_line(tenant, v_emp, v_payload);
          when 'ticket.edit_line' then v_data := push_ticket_edit_line(tenant, v_emp, v_payload);
          when 'ticket.void_line' then v_data := push_ticket_void_line(tenant, v_emp, v_payload);
          when 'ticket.update_meta' then v_data := push_ticket_update_meta(tenant, v_emp, v_payload);
          when 'ticket.move_lines' then v_data := push_ticket_move_lines(tenant, v_emp, v_payload);
          when 'ticket.merge' then v_data := push_ticket_merge(tenant, v_emp, v_payload);
          when 'receipt.create' then v_data := push_receipt_create(tenant, v_emp, v_payload);
          when 'refund.create' then v_data := push_refund_create(tenant, v_emp, v_payload);
          when 'shift.open' then v_data := push_shift_open(tenant, v_emp, v_payload);
          when 'shift.close' then v_data := push_shift_close(tenant, v_emp, v_payload);
          when 'timeclock.punch' then v_data := push_timeclock_punch(tenant, v_emp, v_payload);
          when 'ticket.send' then v_data := push_ticket_send(tenant, v_emp, v_payload);
          when 'ticket.split_line' then v_data := push_ticket_split_line(tenant, v_emp, v_payload);
          when 'ticket.place_lines' then v_data := push_ticket_place_lines(tenant, v_emp, v_payload);
          when 'customer.upsert' then v_data := push_customer_upsert(tenant, v_emp, v_payload);
          when 'ticket.stage' then v_data := push_ticket_stage(tenant, v_emp, v_payload);
          when 'ticket.cancel' then v_data := push_ticket_cancel(tenant, v_emp, v_payload);
          when 'kitchen.mark' then v_data := push_kitchen_mark(tenant, v_emp, v_payload);
          when 'booking.upsert' then v_data := push_booking_upsert(tenant, v_emp, v_payload);
          when 'item.set_available' then v_data := push_item_set_available(tenant, v_emp, v_payload);
          when 'item.set_price' then v_data := push_item_set_price(tenant, v_emp, v_payload);
          when 'item.save' then v_data := push_item_save(tenant, v_emp, v_payload);
          when 'item.remove' then v_data := push_item_remove(tenant, v_emp, v_payload);
          when 'category.save' then v_data := push_category_save(tenant, v_emp, v_payload);
          when 'category.remove' then v_data := push_category_remove(tenant, v_emp, v_payload);
          when 'stock.adjust' then v_data := push_stock_adjust(tenant, v_emp, v_payload);
          when 'tables.add' then v_data := push_tables_add(tenant, v_emp, v_payload);
          when 'printer.save' then v_data := push_printer_save(tenant, v_emp, v_payload);
          when 'company.save' then v_data := push_company_save(tenant, v_emp, v_payload);
          when 'staff.save' then v_data := push_staff_save(tenant, v_emp, v_payload);
          when 'staff.set_pin' then v_data := push_staff_set_pin(tenant, v_emp, v_payload);
          when 'setup.finish' then v_data := push_setup_finish(tenant, v_emp, v_payload);
          when 'cash.move' then v_data := push_cash_move(tenant, v_emp, v_payload);
          when 'drawer.count' then v_data := push_drawer_count(tenant, v_emp, v_payload);
          when 'day.close' then v_data := push_day_close(tenant, v_emp, v_payload);
          when 'payment.correct' then v_data := push_payment_correct(tenant, v_emp, v_payload);
          when 'request.answer' then v_data := push_request_answer(tenant, v_emp, v_payload);
          when 'supplier.save' then v_data := push_supplier_save(tenant, v_emp, v_payload);
          when 'supplier.remove' then v_data := push_supplier_remove(tenant, v_emp, v_payload);
          when 'po.save' then v_data := push_po_save(tenant, v_emp, v_payload);
          when 'po.send' then v_data := push_po_state(tenant, v_emp, v_payload, 'send');
          when 'po.cancel' then v_data := push_po_state(tenant, v_emp, v_payload, 'cancel');
          when 'po.close' then v_data := push_po_state(tenant, v_emp, v_payload, 'close');
          when 'delivery.receive' then v_data := push_delivery_receive(tenant, v_emp, v_payload);
          when 'count.complete' then v_data := push_count_complete(tenant, v_emp, v_payload);
          -- stock between branches (0163)
          when 'transfer.send' then v_data := push_transfer_send(tenant, v_emp, v_payload);
          when 'transfer.receive' then v_data := push_transfer_receive(tenant, v_emp, v_payload);
          when 'transfer.cancel' then v_data := push_transfer_cancel(tenant, v_emp, v_payload);
          when 'transfer.ask' then v_data := push_transfer_ask(tenant, v_emp, v_payload);
          when 'transfer.ask_close' then v_data := push_transfer_ask_close(tenant, v_emp, v_payload);
          when 'tax.save' then v_data := push_tax_save(tenant, v_emp, v_payload);
          when 'role.save' then v_data := push_role_save(tenant, v_emp, v_payload);
          when 'role.remove' then v_data := push_role_remove(tenant, v_emp, v_payload);
          when 'staff.update' then v_data := push_staff_update(tenant, v_emp, v_payload);
          when 'discount.save' then v_data := push_discount_save(tenant, v_emp, v_payload);
          when 'discount.remove' then v_data := push_discount_remove(tenant, v_emp, v_payload);
          when 'addon.save' then v_data := push_addon_save(tenant, v_emp, v_payload);
          when 'addon.remove' then v_data := push_addon_remove(tenant, v_emp, v_payload);
          when 'settings.save' then v_data := push_settings_save(tenant, v_emp, v_payload);
          when 'variants.make' then v_data := push_variants_make(tenant, v_emp, v_payload);
          when 'variants.save' then v_data := push_variants_save(tenant, v_emp, v_payload);
          when 'variant.remove' then v_data := push_variant_remove(tenant, v_emp, v_payload);
          when 'floor.save' then v_data := push_floor_save(tenant, v_emp, v_payload);
          when 'room.rename' then v_data := push_room_rename(tenant, v_emp, v_payload);
          when 'room.remove' then v_data := push_room_remove(tenant, v_emp, v_payload);
          -- a shop's promotions (0110)
          when 'promotion.apply' then v_data := push_promotion_apply(tenant, v_emp, v_payload);
          when 'promotion.reduce' then v_data := push_promotion_reduce(tenant, v_emp, v_payload);
          when 'promotion.lift' then v_data := push_promotion_lift(tenant, v_emp, v_payload);
          -- a shop's deposits (0113)
          when 'deposit.create' then v_data := push_deposit_create(tenant, v_emp, v_payload);
          when 'deposit.pay' then v_data := push_deposit_pay(tenant, v_emp, v_payload);
          when 'deposit.cancel' then v_data := push_deposit_cancel(tenant, v_emp, v_payload);
          when 'deposit.give_back' then v_data := push_deposit_give_back(tenant, v_emp, v_payload);
          -- a shop's customer accounts (0114)
          when 'account.pay' then v_data := push_account_pay(tenant, v_emp, v_payload);
          -- MRA e-invoicing: what a till sent the MRA, and its connection (0132)
          when 'mra.record' then v_data := push_mra_record(tenant, v_emp, v_payload);
          when 'mra.status' then v_data := push_mra_status(tenant, v_emp, v_payload);
          -- 0157: the owner's Go live, from a till of a business in the cloud
          when 'business.go_live' then
            v_data := push_business_go_live(tenant, v_emp, v_payload);
            v_live := to_timestamp((v_data->>'live')::numeric / 1000);
          else raise exception 'unknown-op';
        end case;
        end if;
        v_envelope := jsonb_build_object('op_id', v_op_id, 'status', 'applied', 'data', v_data);
        -- 0157: a dropped change is kept here whole, should it turn out to have been a sale
        insert into sync_ops_applied (op_id, tenant_id, type, result)
          values (v_op_id, tenant, v_logtype, case when v_drop then v_envelope || jsonb_build_object('dropped_op', op) else v_envelope end);
        if v_appr is not null then
          insert into approvals (tenant_id, op_id, op_type, employee_id, approved_by)
            values (tenant, v_op_id, v_logtype, v_emp, v_appr);
        end if;
        res := res || v_envelope;
      exception when others then
        if sqlstate = '23505' then
          select result into v_stored from sync_ops_applied where op_id = v_op_id;
          if found then
            res := res || (v_stored || jsonb_build_object('replayed', true));
          else
            v_envelope := jsonb_build_object('op_id', v_op_id, 'status', 'rejected', 'code', 'conflict');
            insert into sync_ops_applied (op_id, tenant_id, type, result)
              values (v_op_id, tenant, v_logtype, v_envelope);
            res := res || v_envelope;
          end if;
        elsif sqlstate like '40%' or sqlstate like '53%' or sqlstate in ('55P03', '57014') then
          -- transient: stop here; this op and every later one retries.
          -- earlier ops keep their stored results.
          for j in i..n - 1 loop
            rop := p_ops->j;
            res := res || jsonb_build_object('op_id', rop->>'op_id', 'status', 'retry', 'code', 'transient');
          end loop;
          return res;
        else
          v_code := case when sqlerrm ~ '^[a-z0-9-]+$' then sqlerrm else 'error' end;
          if not (v_code = any (codes)) then
            raise warning 'sync_push unexpected op %: %', v_op_id, sqlerrm;
            v_code := 'error';
          end if;
          v_envelope := jsonb_build_object('op_id', v_op_id, 'status', 'rejected', 'code', v_code);
          insert into sync_ops_applied (op_id, tenant_id, type, result)
            values (v_op_id, tenant, v_logtype, v_envelope);
          res := res || v_envelope;
        end if;
      end;
    end;
  end loop;
  return res;
end $function$
;
