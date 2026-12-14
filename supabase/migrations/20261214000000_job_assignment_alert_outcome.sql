-- Follow-up to 20261213200000_job_assignment_alerts.sql (already applied on dev;
-- that file is not edited). Records what really happened to each alert:
--   status  'redirected' = a QA company's email went to the test inbox, not the assignee
--   outcome short fixed label for skipped/redirected rows (no addresses)
--   last_error short sanitized reason for the last failed attempt (no keys, no addresses)
-- Service role only, same as the table. No data is changed.

alter table public.job_assignment_alerts
  add column outcome text,
  add column last_error text;

alter table public.job_assignment_alerts drop constraint job_assignment_alerts_status_check;
alter table public.job_assignment_alerts add constraint job_assignment_alerts_status_check
  check (status in ('pending', 'sending', 'sent', 'redirected', 'skipped', 'failed'));
