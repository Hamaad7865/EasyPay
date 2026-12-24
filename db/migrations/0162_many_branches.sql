-- 0162_many_branches.sql — setting up an account with many branches
-- (docs/superpowers/specs/2026-12-23-many-branches-design.md, sections 5 and 6).
--
--   platform.add_stores(admin, tenant, [{"name", "code"}])   several branches at once, all of them or none. A refusal
--                        names the line: bad-line:<n>:<the code add_store raised>.
--   platform.set_login_branches(admin, tenant, employee, stores[])   where a login works, as the Staff page saves it
--                        (employee_set_stores, 0136); no branches given is every branch.
--   stock_reorder_copy(tenant, employee, from, to[])   one branch's reorder levels given to others, for every product
--                        that has one there. Theirs for other products are left. Needs Edit the catalog, which is
--                        what setting one on a product's page takes; returns how many levels changed.
--
--   restock_lines()      every branch's side of what some branch is low on, for Restock branches.
--
-- Never edit after merge.

create or replace function platform.add_stores(p_admin uuid, p_tenant uuid, p_stores jsonb) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_n integer := 0;
  v_store uuid;
  r record;
begin
  perform platform.require_admin(p_admin);
  if p_stores is null or jsonb_typeof(p_stores) <> 'array' or jsonb_array_length(p_stores) = 0 then raise exception 'no-stores'; end if;
  if jsonb_array_length(p_stores) > 100 then raise exception 'too-many-stores'; end if;
  for r in select s.value ->> 'name' as name, s.value ->> 'code' as code, s.ordinality as n from jsonb_array_elements(p_stores) with ordinality s loop
    begin
      -- every list of branches is in the order they were made, and these are all made at one instant: a microsecond
      -- each keeps them in the order they were typed
      v_store := platform.add_store(p_admin, p_tenant, r.name, r.code);
      update stores set created_at = created_at + r.n * interval '1 microsecond' where id = v_store;
    exception when raise_exception then
      raise exception 'bad-line:%:%', r.n, sqlerrm;
    end;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $fn$;

create or replace function platform.set_login_branches(p_admin uuid, p_tenant uuid, p_employee uuid, p_stores uuid[]) returns uuid
language plpgsql set search_path = public as $fn$
begin
  perform platform.require_admin(p_admin);
  perform set_config('app.tenant_id', p_tenant::text, true);
  if not exists (select 1 from employees where tenant_id = p_tenant and id = p_employee and auth_user_id is not null and deleted_at is null) then
    raise exception 'unknown-login';
  end if;
  perform employee_set_stores(p_tenant, p_employee, case when cardinality(coalesce(p_stores, '{}'::uuid[])) > 0 then p_stores
    else array(select id from stores where tenant_id = p_tenant and deleted_at is null) end);
  insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
    values (p_admin, 'login.branches', p_tenant, jsonb_build_object('employee_id', p_employee, 'stores', to_jsonb(coalesce(p_stores, '{}'::uuid[]))));
  return p_employee;
end $fn$;

create or replace function stock_reorder_copy(p_tenant uuid, p_emp uuid, p_from uuid, p_to uuid[]) returns integer
language plpgsql set search_path = public as $fn$
declare
  v_to uuid[] := array(select distinct s from unnest(coalesce(p_to, '{}'::uuid[])) s where s is not null and s is distinct from p_from order by s);
  v_n integer;
begin
  if not coalesce(has_perm(p_emp, 'items.edit'), false) then raise exception 'forbidden'; end if;
  if cardinality(v_to) = 0 then raise exception 'no-branch'; end if;
  if (select count(*) from stores where tenant_id = p_tenant and deleted_at is null and id = any(v_to || p_from)) <> cardinality(v_to) + 1 then
    raise exception 'unknown-store';
  end if;
  if exists (select 1 from unnest(v_to) s where not works_at(p_emp, s)) then raise exception 'other-branch'; end if;
  -- a branch that never held the product gets an empty level: the product has one at p_from, so nothing of the
  -- item's total is owed to it (stock_level_for, 0067)
  insert into stock_levels (tenant_id, store_id, item_id, variant_id, qty, avg_cost)
    select l.tenant_id, s, l.item_id, l.variant_id, 0, l.avg_cost
      from stock_levels l cross join unnest(v_to) s
     where l.tenant_id = p_tenant and l.store_id = p_from and l.deleted_at is null and l.reorder_point is not null
     order by l.item_id, l.variant_id, s
  on conflict do nothing;
  update stock_levels t set reorder_point = l.reorder_point, reorder_qty = l.reorder_qty
    from stock_levels l
   where l.tenant_id = p_tenant and l.store_id = p_from and l.deleted_at is null and l.reorder_point is not null
     and t.tenant_id = p_tenant and t.store_id = any(v_to) and t.item_id = l.item_id and t.variant_id is not distinct from l.variant_id
     and (t.reorder_point is distinct from l.reorder_point or t.reorder_qty is distinct from l.reorder_qty);
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;

-- Every branch's side of the lines some branch is low on: what Restock branches works out its moves from
-- (web/lib/restock.ts). Asked with the owner's rights, because who has spare is the question and a limited login's own
-- branches cannot answer it; quantities only, never a cost. `coming`: on its way from another branch, asked of one, or
-- still to come on a purchase order, so that nothing is suggested twice.
create or replace function restock_lines()
returns table (store_id uuid, item_id uuid, variant_id uuid, qty integer, reorder_point integer, reorder_qty integer, coming integer, sold30 integer)
language sql stable security definer set search_path = public, pg_temp as $fn$
  with lv as (
    select l.store_id, l.item_id, l.variant_id, l.qty, l.reorder_point, l.reorder_qty
      from stock_levels l
      join stores s on s.tenant_id = l.tenant_id and s.id = l.store_id and s.deleted_at is null
      join items i on i.tenant_id = l.tenant_id and i.id = l.item_id and i.deleted_at is null
      left join item_variants v on v.tenant_id = l.tenant_id and v.id = l.variant_id
     where l.tenant_id = current_tenant_id() and l.deleted_at is null and v.deleted_at is null
  ), need as (
    select distinct item_id from lv where reorder_point is not null and qty <= reorder_point
  ), coming as (
    select t.to_store as store_id, l.item_id, l.variant_id, l.qty
      from stock_transfers t join stock_transfer_lines l on l.tenant_id = t.tenant_id and l.transfer_id = t.id
     where t.tenant_id = current_tenant_id() and t.status = 'sent' and t.deleted_at is null
    union all
    select r.for_store, l.item_id, l.variant_id, l.qty
      from stock_requests r join stock_request_lines l on l.tenant_id = r.tenant_id and l.request_id = r.id
     where r.tenant_id = current_tenant_id() and r.status = 'open' and r.deleted_at is null
    union all
    select o.store_id, l.item_id, l.variant_id,
           greatest(l.qty - coalesce((select sum(d.qty) from delivery_lines d where d.tenant_id = l.tenant_id and d.order_line_id = l.id), 0), 0)::int
      from purchase_orders o join purchase_order_lines l on l.tenant_id = o.tenant_id and l.order_id = o.id
     where o.tenant_id = current_tenant_id() and o.status in ('sent', 'part') and o.deleted_at is null
  ), cs as (
    select c.store_id, c.item_id, c.variant_id, sum(c.qty)::int as qty from coming c join need n on n.item_id = c.item_id group by 1, 2, 3
  ), sold as (
    select m.store_id, m.item_id, m.variant_id, -sum(m.qty)::int as qty
      from need n join stock_movements m on m.tenant_id = current_tenant_id() and m.item_id = n.item_id
     where m.created_at > now() - interval '30 days' and m.reason in ('sale', 'refund') and m.deleted_at is null group by 1, 2, 3
  )
  select lv.store_id, lv.item_id, lv.variant_id, lv.qty, lv.reorder_point, lv.reorder_qty, coalesce(cs.qty, 0), coalesce(sold.qty, 0)
    from lv join need n on n.item_id = lv.item_id
    left join cs on cs.store_id = lv.store_id and cs.item_id = lv.item_id and cs.variant_id is not distinct from lv.variant_id
    left join sold on sold.store_id = lv.store_id and sold.item_id = lv.item_id and sold.variant_id is not distinct from lv.variant_id
$fn$;
revoke all on function restock_lines() from public;
grant execute on function restock_lines() to app_user;
revoke all on function platform.add_stores(uuid, uuid, jsonb), platform.set_login_branches(uuid, uuid, uuid, uuid[]) from public;
