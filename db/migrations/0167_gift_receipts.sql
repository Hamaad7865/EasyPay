-- 0167: a shop's gift receipts, kept.
--
-- A gift receipt is a sale's slip without its prices, for whoever is given the
-- goods to exchange them with. Until now a till printed one and nothing was
-- written down. From here each one printed has its own number, which is the
-- barcode on the slip, and a row: what is on it, until when it can be
-- exchanged, what of it has come back, and whether the shop cancelled it
-- (lost, or printed by mistake).
--
-- gift.print (till to server): a slip was printed. Sent like a sale: by a till
--   that was offline it arrives later.
-- refund.create: "gift": {"id": ...} names the slip the goods came back on.
-- Goods brought back with no slip shown are taken off the sale's slips as well.
--   Inside the date printed on it whoever is at the till may take them back,
--   also past the days to return of an ordinary receipt. What came back is
--   written on the slip. A slip that should not have been taken (cancelled, or
--   used at another till meanwhile) is a fact by the time it gets here: the
--   exchange is stored and flagged, as a credit note's is (0109).
-- gift_receipt_void: the back office cancels one, with a reason.
-- sync_pull: every till of the shop is sent them.
--
-- The settings are in pos_settings.data: giftReceipts ("on" / "off"), giftDays
-- (1 to 365, 14 when not set), giftNote (the conditions printed), and
-- giftDiscounted ("yes" / "no": whether reduced goods can be on one). They are
-- the till's to follow when it prints; the server holds a slip to what was
-- printed on it, whatever the settings say since.

create table if not exists gift_receipts (
  id uuid primary key,
  tenant_id uuid not null references tenants (id) on delete cascade,
  store_id uuid not null,
  device_id uuid not null,
  -- the slip's own number: its barcode
  code text not null check (code ~ '^GR[0-9A-Z]{6,20}$'),
  receipt_id uuid not null,
  valid_to date not null,
  -- [{"line": the order line's id, "name", "qty", "back"}], quantities in thousandths
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) > 0),
  status text not null default 'open' check (status in ('open', 'used', 'void')),
  printed_by uuid,
  printed_at timestamptz not null default now(),
  -- the last exchange it was brought back with
  refund_id uuid,
  used_at timestamptz,
  void_reason text,
  voided_by uuid,
  voided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  server_seq bigint,
  unique (tenant_id, id),
  unique (tenant_id, code),
  foreign key (tenant_id, store_id) references stores (tenant_id, id) on delete cascade,
  foreign key (tenant_id, device_id) references pos_devices (tenant_id, id) on delete restrict,
  foreign key (tenant_id, receipt_id) references receipts (tenant_id, id) on delete restrict,
  foreign key (tenant_id, refund_id) references receipts (tenant_id, id) on delete restrict,
  foreign key (tenant_id, printed_by) references employees (tenant_id, id) on delete set null (printed_by)
);
create index if not exists idx_gift_receipts_printed on gift_receipts (tenant_id, printed_at desc) where deleted_at is null;
create index if not exists idx_gift_receipts_receipt on gift_receipts (tenant_id, receipt_id);
create index if not exists idx_gift_receipts_refund on gift_receipts (tenant_id, refund_id) where refund_id is not null;
create index if not exists idx_gift_receipts_tenant_seq on gift_receipts (tenant_id, server_seq);
alter table gift_receipts enable row level security;
alter table gift_receipts force row level security;
drop policy if exists tenant_isolation on gift_receipts;
create policy tenant_isolation on gift_receipts using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
-- a login limited to some branches reads and changes those branches' own (0160)
drop policy if exists branch_read on gift_receipts;
create policy branch_read on gift_receipts as restrictive for select
  using ((select branch_read()) is null or store_id = any((select branch_read())::uuid[]));
drop trigger if exists trg_touch on gift_receipts;
create trigger trg_touch before insert or update on gift_receipts for each row execute function touch_row();
drop trigger if exists trg_branch on gift_receipts;
create trigger trg_branch before insert or update or delete on gift_receipts for each row
  when (coalesce(current_setting('app.write_branches', true), '') <> '') execute function branch_guard();

alter table receipt_reviews drop constraint if exists receipt_reviews_reason_check;
alter table receipt_reviews add constraint receipt_reviews_reason_check
  check (reason in ('double-pay', 'underpaid', 'overpaid', 'price-drift', 'number-collision', 'price-unapproved',
                    'exchange-unmatched', 'discount-unapproved', 'refund-unapproved', 'credit-note-refused', 'credit-overspent',
                    'deposit-overused', 'account', 'points', 'gift-receipt-refused'));

-- What is still out of a sale is all that its slips can bring back. Goods that
-- came back another way (on the sale's own receipt, on another slip, refunded)
-- are no longer on a slip: its line is held to what the customer still has. A
-- line sold three times with one of them on a slip is left alone until fewer
-- than that one are out. Run when goods come back, and when a slip reaches the
-- server after they did. The slip's refund is the last one that took from it.
create or replace function gift_receipts_settle(p_tenant uuid, p_sale uuid) returns void
language plpgsql set search_path = public as $fn$
declare g record; v_lines jsonb; v_refund uuid;
begin
  for g in select id, lines from gift_receipts
            where tenant_id = p_tenant and receipt_id = p_sale and status = 'open' and deleted_at is null
            order by id for update loop
    select jsonb_agg(x.l || jsonb_build_object('back',
             greatest((x.l->>'back')::int, (x.l->>'qty')::int - greatest(0, coalesce(sold.qty, 0) - coalesce(back.qty, 0)))) order by x.n)
      into v_lines
      from jsonb_array_elements(g.lines) with ordinality as x(l, n)
      left join lateral (select sum(rl.qty)::int as qty from receipt_lines rl
         where rl.tenant_id = p_tenant and rl.receipt_id = p_sale and rl.deleted_at is null and rl.ticket_line_id::text = x.l->>'line') sold on true
      left join lateral (select sum(rl.qty)::int as qty from receipt_lines rl join receipts r on r.tenant_id = p_tenant and r.id = rl.receipt_id
         where rl.tenant_id = p_tenant and r.refund_of = p_sale and r.deleted_at is null and rl.deleted_at is null
           and rl.ticket_line_id::text = x.l->>'line') back on true;
    if v_lines = g.lines then continue; end if;
    select id into v_refund from receipts
      where tenant_id = p_tenant and refund_of = p_sale and deleted_at is null order by created_at desc, device_time desc limit 1;
    update gift_receipts set lines = v_lines, refund_id = v_refund, used_at = now(),
        status = case when exists (select 1 from jsonb_array_elements(v_lines) l where (l->>'back')::int < (l->>'qty')::int) then 'open' else 'used' end
      where id = g.id and tenant_id = p_tenant;
  end loop;
end $fn$;

-- A slip was printed. {id, code, receipt_id, store_id, device_id, valid_to, printed_at,
-- lines: [{ticket_line_id, qty}]}; with no lines, everything the sale still has out.
-- No right is asked: it gives nothing away that the sale did not.
create or replace function push_gift_print(p_tenant uuid, p_emp uuid, p jsonb) returns jsonb
language plpgsql set search_path = public as $fn$
declare
  v_id uuid; v_receipt uuid; v_store uuid; v_device uuid; v_code text; v_valid date; v_at timestamptz;
  v_sold timestamptz; v_lines jsonb; v_asked int;
begin
  begin
    v_id := (p->>'id')::uuid; v_receipt := (p->>'receipt_id')::uuid;
    v_store := (p->>'store_id')::uuid; v_device := (p->>'device_id')::uuid;
    v_code := p->>'code'; v_valid := (p->>'valid_to')::date;
    v_at := least(now(), coalesce((p->>'printed_at')::timestamptz, now()));
  exception when others then raise exception 'bad-payload';
  end;
  if v_id is null or v_receipt is null or v_store is null or v_device is null or v_valid is null
     or v_code is null or v_code !~ '^GR[0-9A-Z]{6,20}$' then raise exception 'bad-payload'; end if;
  if not exists (select 1 from pos_devices where id = v_device and store_id = v_store and tenant_id = p_tenant) then raise exception 'bad-device'; end if;
  select device_time into v_sold from receipts
    where id = v_receipt and tenant_id = p_tenant and type = 'sale' and deleted_at is null;
  if not found then raise exception 'bad-receipt'; end if;
  -- a year is the longest the setting goes; two days more for the till's own clock and time zone
  if v_valid > v_sold::date + 367 then raise exception 'bad-payload'; end if;

  if p ? 'lines' then
    if jsonb_typeof(p->'lines') <> 'array' then raise exception 'bad-payload'; end if;
    begin
      select count(*) into v_asked from jsonb_array_elements(p->'lines');
      select jsonb_agg(jsonb_build_object('line', rl.ticket_line_id, 'name', rl.name_snapshot, 'qty', x.qty, 'back', 0) order by rl.ticket_line_id)
        into v_lines
        from (select (e->>'ticket_line_id')::uuid as line, sum((e->>'qty')::int)::int as qty
                from jsonb_array_elements(p->'lines') e group by 1) x
        join receipt_lines rl on rl.tenant_id = p_tenant and rl.receipt_id = v_receipt and rl.ticket_line_id = x.line and rl.deleted_at is null
       where x.qty > 0 and x.qty <= rl.qty;
    exception when others then raise exception 'bad-payload';
    end;
    if v_asked = 0 then raise exception 'bad-payload'; end if;
    if coalesce(jsonb_array_length(v_lines), 0) <> v_asked then raise exception 'bad-line'; end if;
  else
    select jsonb_agg(jsonb_build_object('line', rl.ticket_line_id, 'name', rl.name_snapshot, 'qty', rl.qty, 'back', 0) order by rl.ticket_line_id)
      into v_lines from receipt_lines rl
     where rl.tenant_id = p_tenant and rl.receipt_id = v_receipt and rl.deleted_at is null;
    if v_lines is null then raise exception 'bad-line'; end if;
  end if;
  insert into gift_receipts (id, tenant_id, store_id, device_id, code, receipt_id, valid_to, lines, printed_by, printed_at)
    values (v_id, p_tenant, v_store, v_device, v_code, v_receipt, v_valid, v_lines, p_emp, v_at);
  perform gift_receipts_settle(p_tenant, v_receipt);
  return jsonb_build_object('gift_receipt_id', v_id, 'code', v_code);
end $fn$;

create or replace function gift_receipt_void(p_tenant uuid, p_emp uuid, p_id uuid, p_reason text) returns void
language plpgsql set search_path = public as $fn$
declare v_status text;
begin
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'bad-payload'; end if;
  select status into v_status from gift_receipts where id = p_id and tenant_id = p_tenant and deleted_at is null for update;
  if not found then raise exception 'bad-gift'; end if;
  if v_status <> 'open' then raise exception 'gift-closed'; end if;
  update gift_receipts set status = 'void', void_reason = left(btrim(p_reason), 200), voided_by = p_emp, voided_at = now()
    where id = p_id and tenant_id = p_tenant;
end $fn$;

-- ---- the functions that change, whole, as they were before this with the parts marked 0167 ----
CREATE OR REPLACE FUNCTION public.push_refund_create(p_tenant uuid, p_emp uuid, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_id uuid; v_orig uuid; v_store uuid; v_device uuid; v_number text;
  o record;
  -- receipt-level targets the line shares must add up to
  v_t_tadd bigint; v_t_tincl bigint; v_w bigint; v_n int; v_i int := 0;
  v_a_sub bigint := 0; v_a_disc bigint := 0; v_a_tadd bigint := 0;
  v_a_tincl bigint := 0; v_a_svc bigint := 0; v_a_rnd bigint := 0;
  v_ls bigint; v_ld bigint; v_lta bigint; v_lti bigint; v_lsv bigint; v_lr bigint; v_div bigint;
  oln record; tx record; sh record; rw record;
  -- this refund
  v_sub bigint := 0; v_disc bigint := 0; v_tadd bigint := 0; v_tincl bigint := 0;
  v_svc bigint := 0; v_rnd bigint := 0; v_total bigint;
  sel jsonb; v_line uuid; v_qty int; v_done int; v_seen uuid[] := '{}';
  v_received bigint; v_cum bigint;
  pay jsonb; v_ptype uuid; v_pamt bigint; v_tender bigint; v_change bigint; v_chunk bigint := 0;
  v_nline uuid;
  v_sm record;
  -- what one of a product comes back at (0135)
  v_cost numeric;
  v_restock boolean := true;
  v_unapp boolean := false;
  -- the shop's return policy (0109)
  v_policy text; v_days int; v_age int;
  v_exch bigint := 0; v_note bigint := 0; v_back bigint := 0; v_ptkind text;
  cn jsonb; v_cn_id uuid; v_cn_number text; v_cn_amount bigint; v_cn_customer uuid; v_cn_valid date;
  -- what goes off the bill of a sale made on account (0114)
  v_acct bigint := 0; v_bill account_bills%rowtype; v_has_bill boolean := false; v_money bigint; v_paid_money bigint;
  v_rflags jsonb := '[]'::jsonb;
  -- loyalty points (0128): taken back of what the sale earned, given back of what it used
  v_ptake bigint := 0; v_pback bigint := 0; v_pleft_e bigint := 0; v_pleft_u bigint := 0; v_pflags jsonb := '[]'::jsonb;
  -- the gift receipt the goods came back on (0167)
  v_gift gift_receipts%rowtype; v_isgift boolean := false; v_gok boolean := false; v_gwhy text; v_today date;
begin
  v_id := (p->>'id')::uuid;
  v_orig := (p->>'refund_of')::uuid;
  v_store := (p->>'store_id')::uuid;
  v_device := (p->>'device_id')::uuid;
  v_number := nullif(p->>'number','');
  if v_id is null or v_orig is null or v_store is null or v_device is null or v_number is null then
    raise exception 'bad-payload'; end if;
  if not exists (select 1 from pos_devices where id = v_device and store_id = v_store) then
    raise exception 'bad-device'; end if;
  select * into o from receipts
    where id = v_orig and tenant_id = p_tenant and type = 'sale' and deleted_at is null;
  if not found then raise exception 'bad-receipt'; end if;
  if nullif(p->>'reason','') is null then raise exception 'bad-payload'; end if;
  -- "Put back into stock" switched off on the till: the goods are faulty
  if p->>'restock' = 'false' then v_restock := false; end if;

  -- The shop's return policy and window (0109). A restaurant refunds as it
  -- always did. Inside the window whoever is at the till returns alone; past
  -- it (and always, with a window of 0) the right to refund is needed, held
  -- or approved, as it was needed for every refund before this.
  select data->>'returns', coalesce((data->>'returnDays')::int, 7)
    into v_policy, v_days
    from pos_settings where tenant_id = p_tenant and deleted_at is null;
  if exists (select 1 from tenants where id = p_tenant and business_type = 'retail') then
    v_policy := coalesce(v_policy, 'exchange');
  else
    v_policy := 'refund'; v_days := 0;
  end if;
  v_age := extract(day from (now() - o.device_time))::int;
  -- Brought back on a gift receipt (0167). The slip gives no money back, also
  -- where the shop refunds. Up to the date printed on it whoever is at the
  -- till takes it back alone; the day is the branch's when the till did it, so
  -- an exchange made offline on the last day is not late. One that was
  -- cancelled, that is for another sale, or that no longer has these goods on
  -- it, lets nobody do anything: the sale's own window decides, and it is flagged.
  if jsonb_typeof(p->'gift') = 'object' then
    v_isgift := true;
    if v_policy = 'refund' then v_policy := 'exchange'; end if;
    select * into v_gift from gift_receipts
      where tenant_id = p_tenant and id::text = lower(p->'gift'->>'id') and deleted_at is null for update;
    v_today := (least(now(), coalesce((p->>'device_time')::timestamptz, now()))
                at time zone coalesce((select timezone from stores where id = v_store and tenant_id = p_tenant), 'UTC'))::date;
    v_gwhy := case
      when v_gift.id is null then 'not-found'
      when v_gift.receipt_id <> v_orig then 'other-sale'
      when v_gift.status = 'void' then 'void'
      when v_gift.status = 'used' then 'used'
      when p->'lines' is not null and exists (
        select 1 from jsonb_array_elements(p->'lines') s
         where not exists (
           select 1 from jsonb_array_elements(v_gift.lines) g
            where (g->>'qty')::int - (g->>'back')::int >= coalesce((s->>'qty')::int, 0)
              and g->>'line' = coalesce(s->>'ticket_line_id',
                (select rl.ticket_line_id::text from receipt_lines rl where rl.tenant_id = p_tenant and rl.id::text = s->>'receipt_line_id')))) then 'used'
    end;
    v_gok := v_gwhy is null and v_today <= v_gift.valid_to;
  end if;
  if not v_gok and not (v_days > 0 and v_age <= v_days) then
    -- A refund needs someone allowed to give one: whoever rang it up, or
    -- whoever approved it. From a login that may not vouch for staff, one
    -- nobody was allowed to give is refused, as it always was. From a till
    -- whose login may (sync_push says which), the customer has the money by
    -- the time it gets here: it is stored either way, and the refund says so
    -- (0082).
    if not may(p_emp, p, 'sale.refund') then
      if coalesce(current_setting('app.till_vouched', true), '') <> '1' then raise exception 'forbidden'; end if;
      v_unapp := true;
    end if;
  end if;

  -- one refund of a given receipt at a time: two tills must not both read the
  -- same "already refunded" figures (contention becomes retry, never a wait)
  if not pg_try_advisory_xact_lock(hashtextextended('refund:' || v_orig::text, 0)) then
    raise exception 'lock-busy' using errcode = '55P03';
  end if;

  -- 1+2. line shares of every component; the last line takes the remainder
  v_t_tadd := o.total - (o.subtotal - o.discount_total + o.service_charge + o.rounding);
  v_t_tincl := o.tax_total - v_t_tadd;
  select count(*), coalesce(sum(line_amount(x.unit_price, x.qty) +
      coalesce((select sum(xm.price) from receipt_line_modifiers xm
        where xm.receipt_line_id = x.id and xm.tenant_id = p_tenant), 0)::bigint), 0)
    into v_n, v_w
    from receipt_lines x where x.receipt_id = v_orig and x.tenant_id = p_tenant;

  drop table if exists _rshare;
  create temp table _rshare (
    oline uuid, tlid uuid, s_name text, s_unit bigint, s_qty int,
    s_sub bigint, s_disc bigint, s_tadd bigint, s_tincl bigint, s_svc bigint, s_rnd bigint
  ) on commit drop;
  drop table if exists _rlines;
  create temp table _rlines (oline uuid, r_name text, r_unit bigint, r_qty int) on commit drop;

  for oln in
    select x.id, x.ticket_line_id, x.name_snapshot, x.unit_price, x.qty,
      line_amount(x.unit_price, x.qty) +
        coalesce((select sum(xm.price) from receipt_line_modifiers xm
          where xm.receipt_line_id = x.id and xm.tenant_id = p_tenant), 0)::bigint as base
    from receipt_lines x where x.receipt_id = v_orig and x.tenant_id = p_tenant
    order by x.ticket_line_id, x.id
  loop
    v_i := v_i + 1;
    if v_i < v_n then
      v_ls := oln.base;
      v_ld := case when v_w > 0 then o.discount_total * oln.base / v_w else 0 end;
      v_lsv := case when v_w > 0 then o.service_charge * oln.base / v_w else 0 end;
      v_lr := case when v_w > 0 then o.rounding * oln.base / v_w else 0 end;
      v_lta := 0; v_lti := 0;
      for tx in select rate_bp, type from receipt_line_taxes
          where receipt_line_id = oln.id and tenant_id = p_tenant loop
        if tx.type = 'added' then
          v_lta := v_lta + ((v_ls - v_ld) * tx.rate_bp + 5000) / 10000;
        else
          v_div := 10000 + tx.rate_bp;
          v_lti := v_lti + ((v_ls - v_ld) * tx.rate_bp + v_div / 2) / v_div;
        end if;
      end loop;
    else
      v_ls := o.subtotal - v_a_sub;
      v_ld := o.discount_total - v_a_disc;
      v_lsv := o.service_charge - v_a_svc;
      v_lr := o.rounding - v_a_rnd;
      v_lta := v_t_tadd - v_a_tadd;
      v_lti := v_t_tincl - v_a_tincl;
    end if;
    v_a_sub := v_a_sub + v_ls; v_a_disc := v_a_disc + v_ld; v_a_svc := v_a_svc + v_lsv;
    v_a_rnd := v_a_rnd + v_lr; v_a_tadd := v_a_tadd + v_lta; v_a_tincl := v_a_tincl + v_lti;
    insert into _rshare values (oln.id, oln.ticket_line_id, oln.name_snapshot, oln.unit_price, oln.qty,
      v_ls, v_ld, v_lta, v_lti, v_lsv, v_lr);
  end loop;

  -- what to refund: the named lines, or everything still unrefunded
  if p->'lines' is null then
    for sh in select * from _rshare loop
      select coalesce(sum(rl2.qty), 0) into v_done
        from receipt_lines rl2 join receipts r2 on r2.tenant_id = p_tenant and r2.id = rl2.receipt_id
        where r2.refund_of = v_orig and r2.deleted_at is null
          and rl2.ticket_line_id = sh.tlid and rl2.deleted_at is null;
      if sh.s_qty - v_done > 0 then
        insert into _rlines values (sh.oline, sh.s_name, sh.s_unit, sh.s_qty - v_done);
      end if;
    end loop;
    if not exists (select 1 from _rlines) then raise exception 'bad-qty'; end if;
  else
    for sel in select value from jsonb_array_elements(p->'lines') as value loop
      if sel->>'receipt_line_id' is not null then
        v_line := (sel->>'receipt_line_id')::uuid;
        select * into sh from _rshare where oline = v_line;
      else
        -- the till names a line by the line of the order it paid for
        select * into sh from _rshare where tlid = (sel->>'ticket_line_id')::uuid;
      end if;
      if not found then raise exception 'bad-line'; end if;
      v_line := sh.oline;
      if v_line = any (v_seen) then raise exception 'bad-payload'; end if;
      v_seen := v_seen || v_line;
      v_qty := coalesce((sel->>'qty')::int, 0);
      if v_qty <= 0 then raise exception 'bad-qty'; end if;
      select coalesce(sum(rl2.qty), 0) into v_done
        from receipt_lines rl2 join receipts r2 on r2.tenant_id = p_tenant and r2.id = rl2.receipt_id
        where r2.refund_of = v_orig and r2.deleted_at is null
          and rl2.ticket_line_id = sh.tlid and rl2.deleted_at is null;
      if v_qty + v_done > sh.s_qty then raise exception 'bad-qty'; end if;
      insert into _rlines values (sh.oline, sh.s_name, sh.s_unit, v_qty);
    end loop;
    if not exists (select 1 from _rlines) then raise exception 'bad-payload'; end if;
  end if;

  -- 3+4. each line returns alloc(done + q) - alloc(done) of its shares
  for rw in select rr.oline, rr.r_qty, sx.tlid, sx.s_qty, sx.s_sub, sx.s_disc, sx.s_tadd,
      sx.s_tincl, sx.s_svc, sx.s_rnd
    from _rlines rr join _rshare sx on sx.oline = rr.oline loop
    select coalesce(sum(rl2.qty), 0) into v_done
      from receipt_lines rl2 join receipts r2 on r2.tenant_id = p_tenant and r2.id = rl2.receipt_id
      where r2.refund_of = v_orig and r2.deleted_at is null
        and rl2.ticket_line_id = rw.tlid and rl2.deleted_at is null;
    v_sub := v_sub + refund_alloc(rw.s_sub, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_sub, v_done, rw.s_qty);
    v_disc := v_disc + refund_alloc(rw.s_disc, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_disc, v_done, rw.s_qty);
    v_tadd := v_tadd + refund_alloc(rw.s_tadd, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_tadd, v_done, rw.s_qty);
    v_tincl := v_tincl + refund_alloc(rw.s_tincl, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_tincl, v_done, rw.s_qty);
    v_svc := v_svc + refund_alloc(rw.s_svc, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_svc, v_done, rw.s_qty);
    v_rnd := v_rnd + refund_alloc(rw.s_rnd, v_done + rw.r_qty, rw.s_qty) - refund_alloc(rw.s_rnd, v_done, rw.s_qty);
  end loop;
  v_total := v_sub - v_disc + v_tadd + v_svc + v_rnd;
  if v_total < 0 then raise exception 'bad-totals'; end if;

  -- money out never exceeds money in: capped by the payments actually received
  -- on the original (amount is already net of change), not by receipts.total
  select coalesce(sum(amount), 0) into v_received from receipt_payments
    where receipt_id = v_orig and tenant_id = p_tenant;
  select coalesce(sum(total), 0) into v_cum from receipts
    where refund_of = v_orig and tenant_id = p_tenant and deleted_at is null;
  if v_cum + v_total > v_received then raise exception 'bad-qty'; end if;

  -- the money going back: validated like receipt payments, must sum exactly
  for pay in select value from jsonb_array_elements(coalesce(p->'payments', '[]'::jsonb)) as value loop
    v_ptype := (pay->>'payment_type_id')::uuid;
    v_pamt := coalesce((pay->>'amount')::bigint, 0);
    if v_ptype is null or v_pamt <= 0 then raise exception 'bad-payment'; end if;
    if not exists (select 1 from payment_types
        where id = v_ptype and (is_active or kind = 'account') and deleted_at is null) then raise exception 'bad-payment'; end if;
    if pay->>'tendered' is not null then
      v_tender := (pay->>'tendered')::bigint;
      v_change := coalesce((pay->>'change')::bigint, -1);
      if v_tender < v_pamt or v_change <> v_tender - v_pamt then raise exception 'bad-change'; end if;
    end if;
    -- by kind (0109): to the new sale, to a credit note, or back to the customer
    select kind into v_ptkind from payment_types where id = v_ptype and tenant_id = p_tenant;
    if v_ptkind = 'exchange' then v_exch := v_exch + v_pamt;
    elsif v_ptkind = 'credit_note' then v_note := v_note + v_pamt;
    elsif v_ptkind = 'account' then
      if pay->>'tendered' is not null then raise exception 'bad-change'; end if;
      v_acct := v_acct + v_pamt;
    else v_back := v_back + v_pamt; end if;
    v_chunk := v_chunk + v_pamt;
  end loop;
  if v_chunk <> v_total then raise exception 'bad-payment'; end if;
  -- money back to the customer only where the shop refunds (0109)
  if v_back > 0 and v_policy <> 'refund' then raise exception 'refund-policy'; end if;
  -- A credit note only out of an exchange, under that policy, and only with
  -- its refund: the note is in the same operation, and the two must agree,
  -- so a note can never exist without the refund that backs it.
  cn := p->'credit_note';
  if v_note > 0 then
    if v_policy <> 'credit' or v_exch = 0 then raise exception 'refund-policy'; end if;
    if cn is null or jsonb_typeof(cn) <> 'object' then raise exception 'bad-payment'; end if;
    begin
      v_cn_id := (cn->>'id')::uuid; v_cn_number := nullif(cn->>'number', ''); v_cn_amount := (cn->>'amount')::bigint;
      v_cn_customer := nullif(cn->>'customer_id', '')::uuid;
      v_cn_valid := nullif(cn->>'valid_to', '')::date;
    exception when others then
      raise exception 'bad-payment';
    end;
    if v_cn_id is null or v_cn_number is null or v_cn_amount is distinct from v_note then raise exception 'bad-payment'; end if;
    if exists (select 1 from credit_notes where tenant_id = p_tenant and (id = v_cn_id or number = v_cn_number)) then raise exception 'bad-payment'; end if;
    if v_cn_customer is not null and not exists (select 1 from customers where id = v_cn_customer and tenant_id = p_tenant) then v_cn_customer := null; end if;
  elsif cn is not null then
    raise exception 'bad-payment';
  end if;

  -- On account (0114). What goes off the bill moves no money, so the
  -- policy above did not ask about it; there must be a bill to take it
  -- off. Past what the bill owes (paid meanwhile at another till), it is
  -- stored: the bill goes below nothing, paid over, and says so. Money
  -- back is at most what was paid with money: the sale's own payments
  -- less its part on account, plus what was paid on its bill, less money
  -- earlier returns gave back; past that it is stored and said.
  select * into v_bill from account_bills where tenant_id = p_tenant and id = v_orig and deleted_at is null for update;
  v_has_bill := found;
  if v_acct > 0 then
    if not v_has_bill then raise exception 'bad-payment'; end if;
    if v_acct > greatest(account_owed(v_bill), 0) then
      v_rflags := v_rflags || jsonb_build_object('why', 'over-returned', 'bill', v_bill.number, 'amount', v_acct, 'owed', account_owed(v_bill));
    end if;
  end if;
  v_money := v_back + v_note + v_exch;
  if v_has_bill and v_money > 0 then
    select v_received - v_bill.amount + v_bill.paid - coalesce(sum(rp.amount), 0) into v_paid_money
      from receipts r
      join receipt_payments rp on rp.tenant_id = r.tenant_id and rp.receipt_id = r.id
      join payment_types pt on pt.tenant_id = rp.tenant_id and pt.id = rp.payment_type_id and pt.kind <> 'account'
     where r.tenant_id = p_tenant and r.refund_of = v_orig and r.type = 'refund' and r.deleted_at is null;
    if v_money > v_paid_money then
      v_rflags := v_rflags || jsonb_build_object('why', 'money-before-paid', 'bill', v_bill.number, 'money', v_money, 'paid', v_paid_money);
    end if;
  end if;
  -- Loyalty points (0128): the till's figures, each held to what is left of
  -- the sale's (what it earned or used, less what refunds before this one
  -- took or gave back; refunds hold them at or below zero). Refunds of one
  -- sale are made one at a time (the lock above).
  if p ? 'points' then
    begin
      v_ptake := coalesce((p->'points'->>'taken')::bigint, 0);
      v_pback := coalesce((p->'points'->>'back')::bigint, 0);
    exception when others then v_ptake := -1; v_pback := -1;
    end;
    select o.points_earned + coalesce(sum(r.points_earned), 0), o.points_used + coalesce(sum(r.points_used), 0)
      into v_pleft_e, v_pleft_u
      from receipts r where r.tenant_id = p_tenant and r.refund_of = v_orig and r.type = 'refund' and r.deleted_at is null;
    if o.customer_id is null then v_pleft_e := 0; v_pleft_u := 0; end if;
    if v_ptake < 0 or v_ptake > greatest(v_pleft_e, 0) then
      v_pflags := v_pflags || jsonb_build_object('why', 'over-returned', 'what', 'taken', 'till', p->'points'->>'taken', 'left', v_pleft_e);
      v_ptake := least(greatest(v_ptake, 0), greatest(v_pleft_e, 0));
    end if;
    if v_pback < 0 or v_pback > greatest(v_pleft_u, 0) then
      v_pflags := v_pflags || jsonb_build_object('why', 'over-returned', 'what', 'back', 'till', p->'points'->>'back', 'left', v_pleft_u);
      v_pback := least(greatest(v_pback, 0), greatest(v_pleft_u, 0));
    end if;
  end if;
  insert into receipts (id, tenant_id, store_id, device_id, ticket_id, number, type, refund_of,
      subtotal, discount_total, tax_total, service_charge, rounding, total, employee_id, device_time, needs_review,
      customer_id, points_earned, points_used)
    values (v_id, p_tenant, v_store, v_device, o.ticket_id, v_number, 'refund', v_orig,
      v_sub, v_disc, v_tadd + v_tincl, v_svc, v_rnd, v_total, p_emp,
      case when p->>'device_time' is null then now() else (p->>'device_time')::timestamptz end,
      v_unapp or v_gwhy is not null or jsonb_array_length(v_rflags) > 0 or jsonb_array_length(v_pflags) > 0,
      case when v_ptake <> 0 or v_pback <> 0 then o.customer_id end, -v_ptake, -v_pback);
  if o.customer_id is not null and v_pback <> v_ptake then
    update customers set points = points + v_pback - v_ptake where tenant_id = p_tenant and id = o.customer_id;
  end if;
  if jsonb_array_length(v_pflags) > 0 then
    insert into receipt_reviews (tenant_id, receipt_id, reason, detail)
      values (p_tenant, v_id, 'points', jsonb_build_object('flags', v_pflags));
  end if;
  if v_acct > 0 or jsonb_array_length(v_rflags) > 0 then
    update account_bills set returned = returned + v_acct, flags = flags || v_rflags
      where tenant_id = p_tenant and id = v_orig;
  end if;
  if jsonb_array_length(v_rflags) > 0 then
    insert into receipt_reviews (tenant_id, receipt_id, reason, detail)
      values (p_tenant, v_id, 'account', jsonb_build_object('flags', v_rflags));
  end if;
  if v_unapp then
    insert into receipt_reviews (tenant_id, receipt_id, reason, detail)
      values (p_tenant, v_id, 'refund-unapproved',
        jsonb_build_object('by', p_emp, 'approved_by', nullif(p->>'approved_by', ''), 'total', v_total));
  end if;

  -- what came back, on the slip it came back on (0167); all of it back, and the slip is used up
  if v_gwhy is not null then
    insert into receipt_reviews (tenant_id, receipt_id, reason, detail)
      values (p_tenant, v_id, 'gift-receipt-refused',
        jsonb_build_object('why', v_gwhy, 'code', coalesce(v_gift.code, p->'gift'->>'code')));
  end if;
  if v_isgift and v_gift.receipt_id = v_orig then
    update gift_receipts set refund_id = v_id, used_at = now(),
        lines = (select jsonb_agg(g || jsonb_build_object('back', least((g->>'qty')::int, (g->>'back')::int + coalesce(b.qty, 0))) order by n)
                   from jsonb_array_elements(v_gift.lines) with ordinality as x(g, n)
                   left join (select sx.tlid, sum(rr.r_qty)::int as qty from _rlines rr join _rshare sx on sx.oline = rr.oline group by sx.tlid) b
                     on b.tlid::text = g->>'line')
      where id = v_gift.id and tenant_id = p_tenant;
    update gift_receipts set status = 'used'
      where id = v_gift.id and tenant_id = p_tenant and status = 'open'
        and not exists (select 1 from jsonb_array_elements(lines) g where (g->>'back')::int < (g->>'qty')::int);
  end if;

  for rw in select rr.oline, rr.r_name, rr.r_unit, rr.r_qty, sx.tlid
    from _rlines rr join _rshare sx on sx.oline = rr.oline loop
    v_nline := gen_random_uuid();
    insert into receipt_lines (id, tenant_id, receipt_id, ticket_line_id, name_snapshot, unit_price, qty, list_price, price_kind, price_label)
      select v_nline, p_tenant, v_id, rw.tlid, rw.r_name, rw.r_unit, rw.r_qty, x.list_price, x.price_kind, x.price_label
        from receipt_lines x where x.id = rw.oline and x.tenant_id = p_tenant;
    insert into receipt_line_modifiers (tenant_id, receipt_line_id, modifier_id, name_snapshot, price, qty)
      select p_tenant, v_nline, modifier_id, name_snapshot, price, qty
      from receipt_line_modifiers where receipt_line_id = rw.oline and tenant_id = p_tenant;
    insert into receipt_line_taxes (tenant_id, receipt_line_id, tax_id, name_snapshot, rate_bp, type)
      select p_tenant, v_nline, tax_id, name_snapshot, rate_bp, type
      from receipt_line_taxes where receipt_line_id = rw.oline and tenant_id = p_tenant;
  end loop;
  -- what came back is on no other slip of this sale either, also when none was shown (0167)
  perform gift_receipts_settle(p_tenant, v_orig);
  -- stock: what comes back goes back on the shelf of the shop taking it back,
  -- at the cost its sale left at; goods collected from a deposit left with
  -- the deposit, and come back at its movement's cost (0135)
  for v_sm in
    -- a line made of others gives its parts back (0112), as they are now
    select x.item_id, x.variant_id, sum(x.qty)::int as qty,
           sum(x.qty) filter (where dc.unit_cost is not null) as dep_qty,
           sum(x.qty * dc.unit_cost) filter (where dc.unit_cost is not null) as dep_value
      from _rlines rr join _rshare sx on sx.oline = rr.oline
      join ticket_lines tl on tl.tenant_id = p_tenant and tl.id = sx.tlid
      cross join lateral stock_parts(p_tenant, tl.item_id, tl.variant_id, rr.r_qty) x
      left join lateral (
        select m.unit_cost from deposit_lines dl
          join stock_movements m on m.tenant_id = dl.tenant_id and m.ref_type = 'deposit' and m.ref_id = dl.deposit_id
         where dl.tenant_id = p_tenant and dl.id = tl.deposit_line_id
           and m.reason = 'deposit' and m.deleted_at is null and m.item_id = x.item_id
           and coalesce(m.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
             = coalesce(x.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
         limit 1) dc on true
     group by x.item_id, x.variant_id
     order by x.item_id, x.variant_id
  loop
    v_cost := (select m.unit_cost from stock_movements m
        where m.tenant_id = p_tenant and m.reason = 'sale' and m.ref_type = 'receipt'
          and m.item_id = v_sm.item_id
          and coalesce(m.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
            = coalesce(v_sm.variant_id, '00000000-0000-0000-0000-000000000000'::uuid)
          and m.ref_id in (select r.id from receipts r where r.tenant_id = p_tenant and r.ticket_id = o.ticket_id)
        order by m.created_at desc limit 1);
    -- all of the product that comes back was collected from deposits: at what
    -- they took it off at. Some of it off the shelf too: one movement holds
    -- one cost, so the sale's, as before, which Item sales reads for the
    -- shelf's line (it reads the deposit's for the other).
    if v_sm.dep_qty = v_sm.qty then
      v_cost := round(v_sm.dep_value / v_sm.dep_qty, 4);
    end if;
    perform stock_move(p_tenant, v_store, v_sm.item_id, v_sm.variant_id, v_sm.qty, 'refund', v_cost,
      'receipt', v_id, p_emp, null);
    -- Not put back on the shelf: it came back, and leaves again as damaged,
    -- so the shelf is as it was and the loss is on the report. A document of
    -- its own: the engine moves a product once for one document.
    if not v_restock then
      perform stock_move(p_tenant, v_store, v_sm.item_id, v_sm.variant_id, -v_sm.qty, 'damaged', null,
        'refund-writeoff', v_id, p_emp, 'Returned, not put back: ' || left(p->>'reason', 120));
    end if;
  end loop;
  insert into receipt_payments (tenant_id, receipt_id, payment_type_id, amount, tendered, change, reference)
    select p_tenant, v_id, (value->>'payment_type_id')::uuid, (value->>'amount')::bigint,
      case when value->>'tendered' is null then null else (value->>'tendered')::bigint end,
      coalesce((value->>'change')::bigint, 0), nullif(value->>'reference','')
    from jsonb_array_elements(coalesce(p->'payments', '[]'::jsonb)) as value;
  -- the credit note, with the refund that backs it (0109)
  if v_note > 0 then
    insert into credit_notes (id, tenant_id, store_id, device_id, number, amount, balance, refund_id, customer_id, valid_to, issued_by)
      values (v_cn_id, p_tenant, v_store, v_device, v_cn_number, v_cn_amount, v_cn_amount, v_id, v_cn_customer, v_cn_valid, p_emp);
  end if;

  drop table _rlines;
  drop table _rshare;
  return jsonb_build_object('receipt_id', v_id, 'number', v_number, 'refund_of', v_orig, 'total', v_total,
    'needs_review', v_unapp or v_gwhy is not null or jsonb_array_length(v_rflags) > 0 or jsonb_array_length(v_pflags) > 0, 'credit_note', case when v_note > 0 then v_cn_number else null end);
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
    'deposit.create','deposit.pay','deposit.cancel','deposit.give_back','account.pay','gift.print'];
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
          -- a shop's gift receipts (0167)
          when 'gift.print' then v_data := push_gift_print(tenant, v_emp, v_payload);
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

CREATE OR REPLACE FUNCTION public.sync_pull(p_store_id uuid, p_cursor bigint, p_lim integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  tbl text;
  cols text;
  r jsonb; m bigint; c int;
  lim int := greatest(least(coalesce(p_lim, 200), 1000), 1);
  cur bigint := coalesce(p_cursor, 0);
  low_cut bigint := null;
  high bigint := null;
  more boolean := false;
  changes jsonb := '{}'::jsonb;
begin
  if current_tenant_id() is null then
    raise exception 'app.tenant_id must be set';
  end if;
  if not exists (select 1 from stores where id = p_store_id) then
    raise exception 'unknown store';
  end if;
  -- deposits past their date, for a shop that cancels them (0113): done
  -- before the pull, so this pull already carries what it changed
  perform deposits_expire(current_tenant_id());
  -- one point in the sequence: writers holding touch_row's exclusive lock
  -- finish first, and new writers wait until this txn commits
  perform pg_advisory_xact_lock_shared(hashtextextended(current_tenant_id()::text, 0));

  foreach tbl in array array[
    'categories','items','item_variants','modifier_groups','modifiers',
    'item_modifier_groups','item_taxes','taxes','discounts','dining_options',
    'payment_types','stores','roles','employees','employee_stores',
    'store_item_overrides','grid_pages','grid_page_items','pos_devices',
    'printers','pos_settings','customers']
  loop
    cols := case tbl when 'employees' then
        'id, tenant_id, name, pin_hash, role_id, auth_user_id, is_active, ' ||
        'created_at, updated_at, deleted_at, server_seq'
      else '*' end;
    execute format(
      'select coalesce(jsonb_agg(t order by t.server_seq), ''[]''::jsonb), ' ||
      'coalesce(max(t.server_seq), %L), count(*) from ' ||
      '(select %s from %I where server_seq > %L and tenant_id = current_tenant_id() ' ||
      'order by server_seq limit %s) t',
      cur, cols, tbl, cur, lim)
      into r, m, c;
    changes := changes || jsonb_build_object(tbl, r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;
  end loop;

  -- tickets + children: this store only; open ones, and ones that changed in
  -- the last 30 days (a ticket changes when it closes, so the close arrives)
  foreach tbl in array array[
    'tickets','ticket_lines','ticket_line_modifiers','ticket_line_taxes']
  loop
    execute format(
      'select coalesce(jsonb_agg(t order by t.server_seq), ''[]''::jsonb), ' ||
      'coalesce(max(t.server_seq), %L), count(*) from (select x.* from %I x %s ' ||
      'where x.server_seq > %L and x.tenant_id = current_tenant_id() ' ||
      'order by x.server_seq limit %s) t',
      cur, tbl,
      case tbl
        when 'tickets' then
          format('join stores s on s.tenant_id = x.tenant_id and s.id = x.store_id and s.id = %L ' ||
            'and (x.status = ''open'' or x.updated_at > now() - interval ''30 days'')', p_store_id)
        when 'ticket_lines' then
          format('join tickets t on t.tenant_id = x.tenant_id and t.id = x.ticket_id and t.store_id = %L ' ||
            'and (t.status = ''open'' or t.updated_at > now() - interval ''30 days'')', p_store_id)
        else
          format('join ticket_lines tl on tl.tenant_id = x.tenant_id and tl.id = x.line_id ' ||
            'join tickets t on t.tenant_id = tl.tenant_id and t.id = tl.ticket_id and t.store_id = %L ' ||
            'and (t.status = ''open'' or t.updated_at > now() - interval ''30 days'')', p_store_id)
      end,
      cur, lim)
      into r, m, c;
    changes := changes || jsonb_build_object(tbl, r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;
  end loop;

  -- receipts: this store, last 30 days
  foreach tbl in array array[
    'receipts','receipt_lines','receipt_line_modifiers','receipt_line_taxes',
    'receipt_payments','receipt_discounts']
  loop
    execute format(
      'select coalesce(jsonb_agg(t order by t.server_seq), ''[]''::jsonb), ' ||
      'coalesce(max(t.server_seq), %L), count(*) from (select x.* from %I x %s ' ||
      'where x.server_seq > %L and x.tenant_id = current_tenant_id() and r.store_id = %L ' ||
      'and r.created_at > now() - interval ''30 days'' order by x.server_seq limit %s) t',
      cur, tbl,
      case tbl
        when 'receipts' then
          'join receipts r on r.tenant_id = x.tenant_id and r.id = x.id'
        when 'receipt_line_modifiers' then
          'join receipt_lines rl on rl.tenant_id = x.tenant_id and rl.id = x.receipt_line_id ' ||
          'join receipts r on r.tenant_id = rl.tenant_id and r.id = rl.receipt_id'
        when 'receipt_line_taxes' then
          'join receipt_lines rl on rl.tenant_id = x.tenant_id and rl.id = x.receipt_line_id ' ||
          'join receipts r on r.tenant_id = rl.tenant_id and r.id = rl.receipt_id'
        else
          'join receipts r on r.tenant_id = x.tenant_id and r.id = x.receipt_id'
      end,
      cur, p_store_id, lim)
      into r, m, c;
    changes := changes || jsonb_build_object(tbl, r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;
  end loop;

  -- tables, sales periods and clock punches: this store. A till needs the
  -- open period and who is clocked in, not the history, so a week is enough.
  -- and what the shop holds of each product (0077): a till that does not know
  -- the table reads past it. And what the back office asked of the store's
  -- tills (0091): each till acts on its own, and one too old to reads past it
  -- and what stands in its rooms beside the tables (0102): walls, doors,
  -- windows, a bar. A till that does not know the table reads past it
  foreach tbl in array array['tables','shifts','timeclock_punches','cash_movements','day_closes','drawer_counts','bookings','stock_levels','till_requests','floor_elements']
  loop
    execute format(
      'select coalesce(jsonb_agg(t order by t.server_seq), ''[]''::jsonb), ' ||
      'coalesce(max(t.server_seq), %L), count(*) from (select x.* from %I x ' ||
      'where x.server_seq > %L and x.tenant_id = current_tenant_id() and x.store_id = %L ' ||
      'and (%s) order by x.server_seq limit %s) t',
      cur, tbl, cur, p_store_id,
      case tbl
        when 'tables' then 'true'
        when 'stock_levels' then 'true'
        when 'floor_elements' then 'true'
        when 'shifts' then 'x.closed_at is null or x.created_at > now() - interval ''7 days'''
        when 'day_closes' then 'x.created_at > now() - interval ''30 days'''
        when 'bookings' then 'x.booked_for > now() - interval ''7 days'''
        else 'x.created_at > now() - interval ''7 days'''
      end,
      lim)
      into r, m, c;
    changes := changes || jsonb_build_object(tbl, r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;
  end loop;

  -- A shop's stock papers (0092): its suppliers, and this store's orders,
  -- deliveries, counts and movements. An order and a delivery arrive with
  -- their lines inside the row, as they stand when the pull runs: a draft's
  -- lines are deleted outright when it is saved again, which rows sent by
  -- sequence would never tell a till. A restaurant is sent none of this, and
  -- a till that does not know these tables reads past them.
  if exists (select 1 from pos_settings where tenant_id = current_tenant_id() and data->>'businessType' = 'retail') then
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from suppliers x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('suppliers', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.*,
                   (select coalesce(jsonb_agg(jsonb_build_object('item_id', l.item_id, 'variant_id', l.variant_id, 'qty', l.qty, 'unit_cost', l.unit_cost,
                             'received', (select coalesce(sum(d.qty), 0)::integer from delivery_lines d where d.tenant_id = l.tenant_id and d.order_line_id = l.id))
                             order by l.item_id, l.variant_id nulls first), '[]'::jsonb)
                      from purchase_order_lines l where l.tenant_id = x.tenant_id and l.order_id = x.id and l.deleted_at is null) as lines
              from purchase_orders x
             where x.server_seq > cur and x.tenant_id = current_tenant_id() and x.store_id = p_store_id
               and (x.status in ('draft', 'sent', 'part') or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('purchase_orders', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.*,
                   (select coalesce(jsonb_agg(jsonb_build_object('item_id', l.item_id, 'variant_id', l.variant_id, 'qty', l.qty, 'unit_cost', l.unit_cost)
                             order by l.item_id, l.variant_id nulls first), '[]'::jsonb)
                      from delivery_lines l where l.tenant_id = x.tenant_id and l.delivery_id = x.id) as lines
              from deliveries x
             where x.server_seq > cur and x.tenant_id = current_tenant_id() and x.store_id = p_store_id
               and x.created_at > now() - interval '30 days'
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('deliveries', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from stock_counts x
             where x.server_seq > cur and x.tenant_id = current_tenant_id() and x.store_id = p_store_id
               and (x.status = 'open' or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('stock_counts', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from stock_count_lines x
              join stock_counts k on k.tenant_id = x.tenant_id and k.id = x.count_id and k.store_id = p_store_id
               and k.status <> 'open' and k.updated_at > now() - interval '30 days'
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('stock_count_lines', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from stock_movements x
             where x.server_seq > cur and x.tenant_id = current_tenant_id() and x.store_id = p_store_id
               and x.created_at > now() - interval '30 days'
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('stock_movements', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    -- The shop's credit notes (0109): every store's, since a note is spent
    -- at any till of the shop; the open ones, and ones that changed in the
    -- last 30 days so a till learns a note was used up or cancelled.
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from credit_notes x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
               and (x.status = 'open' or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('credit_notes', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    -- The shop's gift receipts (0167): every store's, so a till can say where
    -- one it may not take belongs; those that can still be exchanged or ended
    -- not long ago, and ones that changed in the last 30 days.
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from gift_receipts x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
               and ((x.status = 'open' and x.valid_to > current_date - 90) or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('gift_receipts', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    -- The shop's promotions (0110): the live ones, and ones that changed in
    -- the last 30 days so a till learns one was lifted.
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from promotions x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
               and (x.status = 'active' or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('promotions', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    -- The shop's deposits (0113): every store's (one taken here can be
    -- collected at another till), the open ones and ones that changed in the
    -- last 30 days, each with its lines and its payments inside the row as
    -- they stand now: the row changes whenever either does.
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.*,
                   (select coalesce(jsonb_agg(to_jsonb(l) order by l.sort), '[]'::jsonb)
                      from deposit_lines l where l.tenant_id = x.tenant_id and l.deposit_id = x.id) as lines,
                   (select coalesce(jsonb_agg(to_jsonb(q) order by q.device_time, q.id), '[]'::jsonb)
                      from deposit_payments q where q.tenant_id = x.tenant_id and q.deposit_id = x.id) as payments
              from deposits x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
               and (x.status = 'open' or x.owed > 0 or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('deposits', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;

    -- The shop's bills on account (0114): every store's (a customer pays
    -- at any till), the ones that owe or are paid over, and ones that
    -- changed in the last 30 days so a till learns one was paid.
    select coalesce(jsonb_agg(t order by t.server_seq), '[]'::jsonb), coalesce(max(t.server_seq), cur), count(*)
      into r, m, c
      from (select x.* from account_bills x
             where x.server_seq > cur and x.tenant_id = current_tenant_id()
               and (x.amount - x.paid - x.returned <> 0 or x.updated_at > now() - interval '30 days')
             order by x.server_seq limit lim) t;
    changes := changes || jsonb_build_object('account_bills', r);
    if c > 0 then
      if high is null or m > high then high := m; end if;
      if c >= lim and (low_cut is null or m < low_cut) then low_cut := m; end if;
    end if;
    if c >= lim then more := true; end if;
  end if;

  return jsonb_build_object(
    'changes', changes,
    'next_cursor', coalesce(low_cut, high, cur), 'has_more', more,
    'epochs', (select coalesce(jsonb_object_agg(table_name, epoch), '{}'::jsonb) from sync_epoch));
end $function$
;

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
    'gift_receipts','credit_notes','deposit_payments','deposit_lines','deposits',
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

CREATE OR REPLACE FUNCTION platform.clear_test_activity(p_admin uuid, p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  t record;
  v_receipts bigint; v_orders bigint; v_tills bigint; v_codes bigint;
  tbl text;
begin
  perform platform.require_admin(p_admin);
  select id, lower(btrim(coalesce(plan, ''))) = 'offline' as offline into t
    from tenants where id = p_tenant and deleted_at is null;
  if not found then raise exception 'unknown-tenant'; end if;
  if not platform.is_setting_up(p_tenant) then raise exception 'client-live'; end if;
  -- a client that runs on its tablet has nothing of its trying here: its
  -- sales are on the tablet, and its tills are removed one by one
  if t.offline then raise exception 'client-offline'; end if;
  perform set_config('app.tenant_id', p_tenant::text, true);
  -- a till that is sending at this moment makes this wait; not for long
  perform set_config('lock_timeout', '8s', true);

  select count(*) into v_receipts from receipts where tenant_id = p_tenant;
  select count(*) into v_orders from tickets where tenant_id = p_tenant;
  select count(*) into v_tills from pos_devices where tenant_id = p_tenant;
  -- a code made for a new tablet that nobody has used yet stays: it may be in
  -- someone's hand for the day the tablets are set up again
  select count(*) into v_codes from tablet_codes
   where tenant_id = p_tenant and not (device_id is null and used_at is null and ended_at is null);

  -- the shelves first: the level, then the item's total, in the order the
  -- stock engine locks them (0067)
  update stock_levels s set qty = s.qty - b.qty
    from platform.test_sales_on_stock(p_tenant) b
   where s.tenant_id = p_tenant and s.store_id = b.store_id and s.item_id = b.item_id
     and s.variant_id is not distinct from b.variant_id;
  update items i set stock_qty = coalesce(i.stock_qty, 0) - b.qty
    from (select x.item_id, sum(x.qty) as qty from platform.test_sales_on_stock(p_tenant) x group by 1) b
   where i.tenant_id = p_tenant and i.id = b.item_id;
  delete from stock_movements where tenant_id = p_tenant and reason in ('sale', 'refund', 'deposit', 'deposit_release');

  insert into platform.removed_tills (device_id, tenant_id)
    select id, p_tenant from pos_devices where tenant_id = p_tenant
  on conflict do nothing;

  perform set_config('app.purge_tenant', p_tenant::text, true);
  foreach tbl in array array[
    'invoice_payments','invoice_lines','invoices',
    'account_payment_lines','account_payments','account_bills',
    'gift_receipts','credit_notes','deposit_payments','deposit_lines','deposits',
    'bookings','approvals','drawer_counts','payment_corrections','day_closes','cash_movements',
    'receipt_reviews','receipt_discounts','receipt_payments','receipt_line_taxes','receipt_line_modifiers',
    'receipt_lines','receipts','ticket_line_taxes','ticket_line_modifiers','ticket_lines','tickets',
    'timeclock_punches','shifts','sync_ops_applied',
    'till_requests','device_activity','device_keys','pos_devices']
  loop
    execute format('delete from %I where tenant_id = $1', tbl) using p_tenant;
  end loop;
  perform set_config('app.purge_tenant', '', true);
  update invoice_series set next_no = start_no where tenant_id = p_tenant;
  -- a customer's points are the sum of their receipts (0128): none are left
  update customers c set points = coalesce((select sum(r.points_earned - r.points_used) from receipts r
      where r.tenant_id = c.tenant_id and r.customer_id = c.id and r.deleted_at is null), 0)
   where c.tenant_id = p_tenant and c.points <> 0;
  delete from tablet_codes
   where tenant_id = p_tenant and not (device_id is null and used_at is null and ended_at is null);

  insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
    values (p_admin, 'tenant.clear_test', p_tenant,
      jsonb_build_object('receipts', v_receipts, 'orders', v_orders, 'tills', v_tills, 'codes', v_codes));
  return jsonb_build_object('receipts', v_receipts, 'orders', v_orders, 'tills', v_tills, 'codes', v_codes);
end $function$
;

CREATE OR REPLACE FUNCTION platform.go_live_clear(p_tenant uuid, p_admin uuid, p_by jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_receipts bigint; v_orders bigint;
  v_mark jsonb := to_jsonb(clock_timestamp());
  v_live bigint;
  tbl text;
begin
  perform set_config('app.tenant_id', p_tenant::text, true);
  -- a till that is sending at this moment makes this wait; not for long
  perform set_config('lock_timeout', '8s', true);
  v_live := floor(extract(epoch from (v_mark #>> '{}')::timestamptz) * 1000)::bigint;

  select count(*) into v_receipts from receipts where tenant_id = p_tenant;
  select count(*) into v_orders from tickets where tenant_id = p_tenant;

  -- the shelves first: the level, then the item's total, in the order the stock engine locks them (0067)
  update stock_levels s set qty = s.qty - b.qty
    from platform.test_sales_on_stock(p_tenant) b
   where s.tenant_id = p_tenant and s.store_id = b.store_id and s.item_id = b.item_id
     and s.variant_id is not distinct from b.variant_id;
  update items i set stock_qty = coalesce(i.stock_qty, 0) - b.qty
    from (select x.item_id, sum(x.qty) as qty from platform.test_sales_on_stock(p_tenant) x group by 1) b
   where i.tenant_id = p_tenant and i.id = b.item_id;
  delete from stock_movements where tenant_id = p_tenant and reason in ('sale', 'refund', 'deposit', 'deposit_release');

  -- what was rung up, children first; the tills, their keys and what they were asked stay
  perform set_config('app.purge_tenant', p_tenant::text, true);
  foreach tbl in array array[
    'invoice_payments','invoice_lines','invoices',
    'account_payment_lines','account_payments','account_bills',
    'gift_receipts','credit_notes','deposit_payments','deposit_lines','deposits',
    'bookings','approvals','drawer_counts','payment_corrections','day_closes','cash_movements',
    'receipt_reviews','receipt_discounts','receipt_payments','receipt_line_taxes','receipt_line_modifiers',
    'receipt_lines','receipts','ticket_line_taxes','ticket_line_modifiers','ticket_lines','tickets',
    'timeclock_punches','shifts']
  loop
    execute format('delete from %I where tenant_id = $1', tbl) using p_tenant;
  end loop;
  perform set_config('app.purge_tenant', '', true);
  -- each branch's invoices number from where its series was set to start (0159)
  update invoice_series set next_no = start_no where tenant_id = p_tenant;
  -- a customer's points are the sum of their receipts (0128): none are left
  update customers c set points = coalesce((select sum(r.points_earned - r.points_used) from receipts r
      where r.tenant_id = c.tenant_id and r.customer_id = c.id and r.deleted_at is null), 0)
   where c.tenant_id = p_tenant and c.points <> 0;
  -- the bills number from 1 again
  update pos_devices set last_receipt_seq = 0 where tenant_id = p_tenant and last_receipt_seq <> 0;

  -- the tills: empty what you hold (0155), and the business is live from this moment
  insert into pos_settings (tenant_id, data) values (p_tenant, jsonb_build_object('cleared', v_mark, 'live', v_live))
    on conflict (tenant_id) do update set data = pos_settings.data || excluded.data;
  delete from platform.setting_up where tenant_id = p_tenant;

  -- the log holds a login: from a till, the owner's (push_business_go_live); a business with none is not written down
  if p_admin is not null then
    insert into platform.audit (admin_auth_user_id, action, tenant_id, detail)
      values (p_admin, 'tenant.live', p_tenant,
        coalesce(p_by, '{}'::jsonb) || jsonb_build_object('cleared', true, 'receipts', v_receipts, 'orders', v_orders));
  end if;
  return jsonb_build_object('receipts', v_receipts, 'orders', v_orders, 'cleared', v_mark, 'live', v_live);
end $function$
;
