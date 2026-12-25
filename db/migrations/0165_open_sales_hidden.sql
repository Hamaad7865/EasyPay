-- 0165: a sale left open that no till holds any more can be taken off the
-- back office's list. Only a mark: the sale stays open, so a till that does
-- still hold it can be paid and the server takes the receipt as always.
alter table tickets add column if not exists hidden_at timestamptz;
alter table tickets add column if not exists hidden_by uuid;
