-- Dedupe assigned-tech reminders per job, assignee, kind, and scheduled slot.
-- A reassignment can then email the new tech without letting a cron retry
-- send twice to the same tech.
--
-- Show this SQL in the pull request before it runs. Apply to the dev project
-- first (cotooydvktvngmtwahmg). Never apply to production unless Andrew says so.
-- Do not apply this from the pull request itself.
--
-- 20261229160000 is already applied on dev, so this is a follow-up migration.
-- Backward compatible: existing rows keep their assignee_id, and the old
-- primary key already made (org_id, job_id, reminder_type, scheduled_for)
-- unique, so adding assignee_id cannot collide.

alter table public.tech_job_reminders
  drop constraint if exists tech_job_reminders_pkey;

alter table public.tech_job_reminders
  add constraint tech_job_reminders_pkey
  primary key (org_id, job_id, reminder_type, scheduled_for, assignee_id);
