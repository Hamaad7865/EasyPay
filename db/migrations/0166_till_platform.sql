-- 0166: a till runs on an Android tablet or on a Windows computer, and /admin says which.
--
-- The owner: "when creating tills branches make me choose between windows and android".
--
--   - stores.till_platform: what a branch's tills run on. Chosen when /admin adds the branch, and changed there
--     (platform.set_store_platform). It is what a new till's code starts from, not a rule: a branch may have both;
--   - tablet_codes.platform: what a code sets up. Chosen when it is made; not said, it is the branch's, or for a
--     replacement what the till runs on now;
--   - pos_devices.platform: what a till runs on. From its code, or from what the till says when a login sets it up.
--
-- redeem_tablet_code takes a seventh word, p_platform: what is asking. Not said, it is Android: every Android build up
-- to 0.9.40 says nothing. A code for the other one is refused 'wrong-platform' and stays unused.
--
-- What was there before is Android, as the only till given to clients was the tablet's; a till whose app calls itself
-- "windows-..." (the first Windows build, on dev) is Windows. The words added at the end of each function may be left
-- out, so the API and the back office from before this keep working until they are released.
-- Never edit after merge.

alter table stores add column if not exists till_platform text not null default 'android'
  constraint stores_till_platform_check check (till_platform in ('android', 'windows'));
alter table tablet_codes add column if not exists platform text not null default 'android'
  constraint tablet_codes_platform_check check (platform in ('android', 'windows'));
alter table pos_devices add column if not exists platform text not null default 'android'
  constraint pos_devices_platform_check check (platform in ('android', 'windows'));
update pos_devices set platform = 'windows' where app_version like 'windows-%';

-- each has one word more: the one without it goes, or a call that leaves it out would fit both
drop function if exists tablet_code_make(uuid, uuid, uuid);
drop function if exists platform.tablet_code_add(uuid, uuid);
drop function if exists platform.tablet_code_move(uuid, uuid);
drop function if exists redeem_tablet_code(text, uuid, text, text, text, uuid);

-- What a branch's tills run on. Its tills and the codes already made stay what they are.
create or replace function platform.set_store_platform(p_admin uuid, p_store uuid, p_platform text) returns void
language plpgsql set search_path = public as $fn$
declare s record;
begin
  perform platform.require_admin(p_admin);
  if p_platform is null or p_platform not in ('android', 'windows') then raise exception 'bad-platform'; end if;
  select tenant_id, name, till_platform into s from stores where id = p_store and deleted_at is null for update;
  if not found then raise exception 'unknown-store'; end if;
  if s.till_platform = p_platform then return; end if;
  perform set_config('app.tenant_id', s.tenant_id::text, true);
  update stores set till_platform = p_platform where id = p_store;
  insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
    values (p_admin, 'store.platform', s.tenant_id, jsonb_build_object('store_id', p_store, 'name', s.name, 'from', s.till_platform, 'to', p_platform));
end $fn$;

create or replace function tablet_code_make(p_tenant uuid, p_store uuid, p_device uuid, p_platform text default null) returns jsonb
language plpgsql set search_path = public as $fn$
declare
  v_abc constant text := 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
  v_bytes bytea;
  v_code text;
  v_id uuid;
  -- not said: what the till runs on now, or what the store's tills do
  v_platform text := coalesce(p_platform, (select platform from pos_devices where id = p_device),
    (select till_platform from stores where id = p_store), 'android');
  i int;
begin
  if v_platform not in ('android', 'windows') then raise exception 'bad-platform'; end if;
  loop
    v_bytes := gen_random_bytes(12);
    v_code := '';
    for i in 0..11 loop
      v_code := v_code || substr(v_abc, get_byte(v_bytes, i) % 30 + 1, 1);
    end loop;
    begin
      insert into tablet_codes (tenant_id, store_id, code_hash, hint, device_id, platform)
        values (p_tenant, p_store, digest(v_code, 'sha256'), right(v_code, 4), p_device, v_platform)
        returning id into v_id;
      exit;
    exception when unique_violation then
      -- the same twelve characters twice: another is drawn
    end;
  end loop;
  return jsonb_build_object('id', v_id,
    'code', substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4));
end $fn$;

create or replace function platform.tablet_code_add(p_admin uuid, p_store uuid, p_platform text default null) returns jsonb
language plpgsql set search_path = public as $fn$
declare v_tenant uuid; v_out jsonb;
begin
  perform platform.require_admin(p_admin);
  select tenant_id into v_tenant from stores where id = p_store and deleted_at is null;
  if not found then raise exception 'unknown-store'; end if;
  perform set_config('app.tenant_id', v_tenant::text, true);
  v_out := tablet_code_make(v_tenant, p_store, null, p_platform);
  insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
    values (p_admin, 'tablet.add', v_tenant, jsonb_build_object('store_id', p_store, 'code_id', v_out->>'id',
      'platform', (select platform from tablet_codes where id = (v_out->>'id')::uuid)));
  return v_out;
end $fn$;

create or replace function platform.tablet_code_move(p_admin uuid, p_device uuid, p_platform text default null) returns jsonb
language plpgsql set search_path = public as $fn$
declare d record; v_out jsonb;
begin
  perform platform.require_admin(p_admin);
  select tenant_id, store_id, code, deleted_at into d from pos_devices where id = p_device;
  if not found then raise exception 'unknown-till'; end if;
  -- a till that was deactivated is reactivated first: a code must not bring it back by the side door
  if d.deleted_at is not null then raise exception 'till-off'; end if;
  perform set_config('app.tenant_id', d.tenant_id::text, true);
  -- the tablet that was this till can no longer send or fetch
  perform revoke_device_key(p_device);
  -- the code it was set up with, and one made for a move that never happened
  update tablet_codes set ended_at = now() where device_id = p_device and ended_at is null;
  v_out := tablet_code_make(d.tenant_id, d.store_id, p_device, p_platform);
  insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
    values (p_admin, 'tablet.move', d.tenant_id, jsonb_build_object('device_id', p_device, 'code', d.code, 'code_id', v_out->>'id',
      'platform', (select platform from tablet_codes where id = (v_out->>'id')::uuid)));
  return v_out;
end $fn$;

-- What /admin shows of a client's codes, with what each is for.
create or replace function platform.tablet_codes(p_tenant uuid) returns jsonb
language sql stable set search_path = public as $fn$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'hint', c.hint, 'platform', c.platform, 'store_id', c.store_id, 'store', s.name,
      'device_id', c.device_id, 'till', d.name, 'till_code', d.code,
      'state', case when c.ended_at is not null then 'ended' when c.used_at is not null then 'used' else 'waiting' end,
      'made_at', c.created_at, 'used_at', c.used_at, 'ended_at', c.ended_at
    ) order by c.created_at desc, c.id), '[]'::jsonb)
    from tablet_codes c
    join stores s on s.tenant_id = c.tenant_id and s.id = c.store_id
    left join pos_devices d on d.tenant_id = c.tenant_id and d.id = c.device_id
   where c.tenant_id = p_tenant;
$fn$;

-- As 0100 left it, with what is asking.
create or replace function redeem_tablet_code(p_code text, p_device uuid, p_tablet text, p_name text, p_app text, p_must uuid,
  p_platform text default null)
returns jsonb language plpgsql set search_path = public as $fn$
declare
  v_code text := tablet_code_plain(p_code);
  v_tablet text := btrim(coalesce(p_tablet, ''));
  c record; t record; d record;
  v_emp uuid; v_device uuid; v_key text; v_n int; v_moved boolean;
begin
  if length(v_code) <> 12 or p_device is null or v_tablet = '' or length(v_tablet) > 80 then
    return jsonb_build_object('ok', false, 'why', 'bad-code');
  end if;
  -- held to the end: two tablets typing the same code take their turn
  select * into c from tablet_codes where code_hash = digest(v_code, 'sha256') for update;
  if not found then return jsonb_build_object('ok', false, 'why', 'bad-code'); end if;
  if c.ended_at is not null then return jsonb_build_object('ok', false, 'why', 'ended'); end if;
  -- used: only the tablet that used it may ask again
  if c.used_at is not null and c.tablet is distinct from v_tablet then
    return jsonb_build_object('ok', false, 'why', 'used');
  end if;
  -- a code is for a tablet or for a Windows computer; the other is refused, and the code stays to be used
  if c.platform <> coalesce(p_platform, 'android') then
    return jsonb_build_object('ok', false, 'why', 'wrong-platform', 'platform', c.platform);
  end if;
  -- a tablet filled from a backup: only the code made for that till's replacement
  if p_must is not null and c.device_id is distinct from p_must then
    return jsonb_build_object('ok', false, 'why', 'other-till');
  end if;
  select id, name, status into t from tenants where id = c.tenant_id;
  if t.status is distinct from 'active' then return jsonb_build_object('ok', false, 'why', 'suspended'); end if;
  perform set_config('app.tenant_id', c.tenant_id::text, true);
  -- whom the till's key stands for: the business's own login that may set up
  -- tills (the owner's), as if that login had set this tablet up
  select e.id into v_emp from employees e
   where e.tenant_id = c.tenant_id and e.deleted_at is null and e.is_active and has_perm(e.id, 'settings.device')
   order by (e.auth_user_id is not null) desc, e.created_at, e.id
   limit 1;
  if v_emp is null then return jsonb_build_object('ok', false, 'why', 'no-owner'); end if;

  v_moved := c.device_id is not null and c.used_at is null;
  if c.device_id is not null then
    -- a till moved to this tablet, or this tablet asking again
    v_device := c.device_id;
    select deleted_at into d from pos_devices where id = v_device and tenant_id = c.tenant_id;
    if not found or d.deleted_at is not null then return jsonb_build_object('ok', false, 'why', 'till-off'); end if;
    update pos_devices set app_version = coalesce(p_app, app_version), platform = c.platform, last_seen_at = now() where id = v_device;
  else
    v_device := p_device;
    if exists (select 1 from pos_devices where id = v_device) then
      return jsonb_build_object('ok', false, 'why', 'bad-device');
    end if;
    -- the first of T1, T2, ... the store does not have, deactivated tills counted
    select min(n) into v_n from generate_series(1, 999) n
     where not exists (select 1 from pos_devices p
       where p.tenant_id = c.tenant_id and p.store_id = c.store_id and p.code = 'T' || n);
    insert into pos_devices (id, tenant_id, store_id, name, code, app_version, platform, last_seen_at)
      values (v_device, c.tenant_id, c.store_id,
        coalesce(nullif(btrim(left(btrim(coalesce(p_name, '')), 40)), ''), 'Till ' || v_n), 'T' || v_n, p_app, c.platform, now());
  end if;
  v_key := issue_device_key(v_emp, v_device);
  update tablet_codes set used_at = coalesce(used_at, now()), tablet = v_tablet, device_id = v_device where id = c.id;
  select name, code, last_receipt_seq into d from pos_devices where id = v_device;
  return jsonb_build_object('ok', true, 'tenant_id', c.tenant_id, 'business', t.name, 'store_id', c.store_id,
    'device_id', v_device, 'key', v_key, 'last_receipt_seq', d.last_receipt_seq, 'name', d.name, 'code', d.code,
    'moved', v_moved);
end $fn$;

-- For the API's owner connection only, as before.
revoke all on function tablet_code_make(uuid, uuid, uuid, text) from public;
revoke all on function redeem_tablet_code(text, uuid, text, text, text, uuid, text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'app_user') then
    revoke all on function tablet_code_make(uuid, uuid, uuid, text) from app_user;
    revoke all on function redeem_tablet_code(text, uuid, text, text, text, uuid, text) from app_user;
  end if;
end $$;
