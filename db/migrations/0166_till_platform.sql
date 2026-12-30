-- 0166: a till runs on an Android tablet or on a Windows computer, and /admin says which.
--
-- The owner: "when creating tills branches make me choose between windows and android".
--
--   - stores.till_platform: what a branch's tills run on. It is what a new till's code starts from, not a rule: a
--     branch may have both;
--   - tablet_codes.platform: what a code sets up;
--   - pos_devices.platform: what a till runs on. From its code, or from what the till says when a login sets it up.
--
-- Columns only: the rules are in web/lib/till-codes.ts, and no function is added or changed. What was there before is
-- Android, as the only till given to clients was the tablet's; a till whose app calls itself "windows-..." (the first
-- Windows build, on dev) is Windows. The API and the back office from before this go on working beside it.
-- Never edit after merge.

alter table stores add column if not exists till_platform text not null default 'android'
  constraint stores_till_platform_check check (till_platform in ('android', 'windows'));
alter table tablet_codes add column if not exists platform text not null default 'android'
  constraint tablet_codes_platform_check check (platform in ('android', 'windows'));
alter table pos_devices add column if not exists platform text not null default 'android'
  constraint pos_devices_platform_check check (platform in ('android', 'windows'));
update pos_devices set platform = 'windows' where app_version like 'windows-%';
