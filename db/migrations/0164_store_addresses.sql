-- 0164_store_addresses.sql — many branches added at once, with their addresses and phones
-- (docs/superpowers/specs/2026-12-23-many-branches-design.md, section 6).
--
--   platform.add_stores(admin, tenant, [{"name", "code", "address", "phone"}])   as 0162's, and each line may say its
--                        branch's address and phone, which its tills print and the MRA receives. Left out or blank,
--                        they stay empty, and the branch prints the business's: Company details sets them later.
--
-- Source: add_stores is 0162's. Never edit after merge.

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
  for r in select s.value ->> 'name' as name, s.value ->> 'code' as code, s.value ->> 'address' as address, s.value ->> 'phone' as phone, s.ordinality as n
             from jsonb_array_elements(p_stores) with ordinality s loop
    begin
      -- every list of branches is in the order they were made, and these are all made at one instant: a microsecond
      -- each keeps them in the order they were typed
      v_store := platform.add_store(p_admin, p_tenant, r.name, r.code);
      update stores set created_at = created_at + r.n * interval '1 microsecond',
        address = nullif(btrim(r.address), ''), phone = nullif(btrim(r.phone), '') where id = v_store;
    exception when raise_exception then
      raise exception 'bad-line:%:%', r.n, sqlerrm;
    end;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $fn$;

revoke all on function platform.add_stores(uuid, uuid, jsonb) from public;
