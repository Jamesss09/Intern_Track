-- The client can compute a four-hour morning and a four-hour afternoon even
-- when the two sessions describe the same hours (AM 08:00–12:00, PM 10:00–14:00).
-- `total_minutes` was the only thing checked, so a buggy or modified client
-- could publish an official TMC record with overlapping time pairs.
--
-- Times are stored as zero-padded `HH:MM` text, so lexicographic order is clock
-- order within one day. The constraint is NOT VALID so deploying it cannot fail
-- on rows already in production; it is enforced for every new insert and update.
-- Find historical offenders with:
--   select id, date, am_time_out, pm_time_in
--     from public.time_records
--    where am_time_out is not null and pm_time_in is not null
--      and pm_time_in < am_time_out;

alter table public.time_records
  add constraint time_records_session_order
  check (
    am_time_out is null
    or pm_time_in is null
    or pm_time_in >= am_time_out
  ) not valid;

comment on constraint time_records_session_order on public.time_records is
  'PM must not start before AM ends; prevents double-counted overlapping sessions.';
