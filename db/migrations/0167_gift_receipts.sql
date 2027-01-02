-- 0167: a shop's gift receipts, kept.
--
-- A gift receipt is a sale's slip without its prices, for whoever is given the
-- goods to exchange them with. Until now a till printed one and nothing was
-- written down. From here each one printed has its own number, which is the
-- barcode on the slip, and a row: what is on it, until when it can be
-- exchanged, what of it has come back, and whether the shop cancelled it
-- (lost, or printed by mistake).
--
-- Here is the table alone. The rules are in TypeScript, web/lib/gift-receipts.ts:
-- what a till sends (gift.print, and a refund.create that names the slip the
-- goods came back on) and is sent reaches them by till-transfers.ts, and the
-- back office cancels one there. No function of the database changes.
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
  -- deleting all transactions, clearing a trial and going live delete the sales, and their slips go with them
  foreign key (tenant_id, receipt_id) references receipts (tenant_id, id) on delete cascade,
  foreign key (tenant_id, refund_id) references receipts (tenant_id, id) on delete set null (refund_id),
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
