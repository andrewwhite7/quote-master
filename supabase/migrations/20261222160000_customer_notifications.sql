-- Customer notification log (notifications v1, slice 1).
-- Pending and finished automatic customer emails. Service role only.
-- RLS is on and there are no client policies, same as job_assignment_alerts.
--
-- Show this SQL in the pull request before it runs. Apply to the dev project
-- first (cotooydvktvngmtwahmg). Never apply to production unless Andrew says so.
-- This slice does not insert rows and does not send mail.

create table public.customer_notifications (
  org_id uuid not null references public.organizations(id) on delete cascade,
  job_id text not null,
  kind text not null check (kind in ('job_booked', 'day_before', 'job_finished')),
  -- Day-before: the scheduledDate (YYYY-MM-DD). Others: ''.
  schedule_key text not null default '',
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'skipped', 'redirected', 'failed')),
  attempts integer not null default 0,
  outcome text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  primary key (org_id, job_id, kind, schedule_key)
);

create index customer_notifications_open_idx
  on public.customer_notifications (org_id, status)
  where status in ('pending', 'sending');

alter table public.customer_notifications enable row level security;
revoke all on public.customer_notifications from anon, authenticated;

-- Atomically take a company's open rows. Two concurrent calls cannot both get
-- one row. A row stuck in 'sending' is taken again after 10 minutes. Each
-- claim counts as an attempt; the server gives up at 3.
create function public.claim_customer_notifications(p_org_id uuid, p_limit integer default 25)
returns setof public.customer_notifications
language sql
security definer
set search_path = public
as $$
  update public.customer_notifications a
  set status = 'sending', attempts = a.attempts + 1, claimed_at = now()
  where (a.org_id, a.job_id, a.kind, a.schedule_key) in (
    select b.org_id, b.job_id, b.kind, b.schedule_key
    from public.customer_notifications b
    where b.org_id = p_org_id
      and (b.status = 'pending' or (b.status = 'sending' and b.claimed_at < now() - interval '10 minutes'))
      and b.attempts < 3
    order by b.created_at, b.kind, b.job_id
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  returning a.*;
$$;

revoke all on function public.claim_customer_notifications(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_customer_notifications(uuid, integer) to service_role;
