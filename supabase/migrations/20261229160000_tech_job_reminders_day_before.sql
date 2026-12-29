-- Allow the assigned-tech day-before reminder kind on the existing
-- tech_job_reminders table. Morning-of and 1-hour-before rows stay valid.
--
-- Show this SQL in the pull request before it runs. Apply to the dev project
-- first (cotooydvktvngmtwahmg). Never apply to production unless Andrew says so.
-- Do not apply this from the pull request itself.
--
-- Backward compatible: existing rows keep their reminder_type. The primary
-- key is unchanged, so cron retries, reschedules, and reassignment still
-- dedupe on (org_id, job_id, reminder_type, scheduled_for).

alter table public.tech_job_reminders
  drop constraint if exists tech_job_reminders_reminder_type_check;

alter table public.tech_job_reminders
  add constraint tech_job_reminders_reminder_type_check
  check (reminder_type in ('tech_morning_of', 'tech_1h_before', 'tech_day_before'));
