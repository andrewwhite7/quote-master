-- Assigned-tech pre-job reminders (morning-of and 1 hour before).
-- Service role only: RLS is on and there are no client policies, same as
-- customer_notifications and job_assignment_alerts.
--
-- Show this SQL in the pull request before it runs. Apply to the dev project
-- first (cotooydvktvngmtwahmg). Never apply to production unless Andrew says so.
-- No backfill: jobs already on the calendar send nothing until the next due
-- window after this table exists.
--
-- scheduled_for is the job's local start key (YYYY-MM-DDTHH:MM, or the date
-- when the arrival window has no start). A reschedule writes a new key, so
-- the old send does not block the new time.

create table public.tech_job_reminders (
  org_id uuid not null references public.organizations(id) on delete cascade,
  job_id text not null,
  reminder_type text not null check (reminder_type in ('tech_morning_of', 'tech_1h_before')),
  scheduled_for text not null,
  assignee_id text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'skipped', 'redirected', 'failed')),
  attempts integer not null default 0,
  outcome text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  primary key (org_id, job_id, reminder_type, scheduled_for)
);

create index tech_job_reminders_open_idx
  on public.tech_job_reminders (org_id, status)
  where status in ('pending', 'sending');

alter table public.tech_job_reminders enable row level security;
revoke all on public.tech_job_reminders from anon, authenticated;
