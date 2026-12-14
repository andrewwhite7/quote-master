-- Job assignment alerts. Postgres only records that a job was assigned; the
-- server (POST /api/jobs/assignment-alerts) sends the email. Jobs reach the
-- database from the browser's dirty-row upload, possibly long after an offline
-- edit, so detection has to live here and delivery has to be retryable.
--
-- Service role only: RLS is on and there are no client policies.
-- No backfill: jobs that are already assigned send nothing on deploy.

create table public.job_assignment_alerts (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  job_id      text not null,
  job_rev     bigint not null,
  assignee_id text not null,
  assigned_by uuid references auth.users(id) on delete set null,
  status      text not null default 'pending'
              check (status in ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts    integer not null default 0,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  sent_at     timestamptz,
  -- One saved change makes one row, so a replayed save can't add a second.
  primary key (org_id, job_id, job_rev)
);
create index job_assignment_alerts_open_idx on public.job_assignment_alerts (org_id, status)
  where status in ('pending', 'sending');

alter table public.job_assignment_alerts enable row level security;
revoke all on public.job_assignment_alerts from anon, authenticated;

-- AFTER trigger: only rows that were really written get here (a stale upload
-- dropped by check_rev never fires it). The assignee on the saved row is what
-- counts, never the request.
create function public.record_job_assignment()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  now_id text := coalesce(new.data ->> 'assigneeId', '');
  was_id text;
begin
  if now_id = '' or new.deleted or coalesce(new.data ->> 'status', '') = 'cancelled' then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    was_id := coalesce(old.data ->> 'assigneeId', '');
    if was_id = now_id then return null; end if;
  end if;
  -- Assigning yourself tells you nothing new.
  if new.updated_by is not null and new.updated_by::text = now_id then return null; end if;
  -- A tech's save never sends (techs can only keep a job on themselves).
  if new.updated_by is not null and exists (
    select 1 from public.members m
    where m.org_id = new.org_id and m.user_id = new.updated_by and m.role = 'tech'
  ) then return null; end if;
  insert into public.job_assignment_alerts (org_id, job_id, job_rev, assignee_id, assigned_by)
  values (new.org_id, new.id, new.rev, now_id, new.updated_by)
  on conflict do nothing;
  return null;
end
$$;
create trigger z_job_assignment_alert after insert or update on public.jobs
  for each row execute function public.record_job_assignment();

-- Atomically take a company's open rows. Two concurrent calls can't both get
-- one row. A row stuck in 'sending' (the server died mid-send) is taken again
-- after 10 minutes. Each claim counts as an attempt; the server gives up at 3.
create function public.claim_job_assignment_alerts(p_org_id uuid, p_limit integer default 25)
returns setof public.job_assignment_alerts
language sql security definer
set search_path = public
as $$
  update public.job_assignment_alerts a
  set status = 'sending', attempts = a.attempts + 1, claimed_at = now()
  where (a.org_id, a.job_id, a.job_rev) in (
    select b.org_id, b.job_id, b.job_rev from public.job_assignment_alerts b
    where b.org_id = p_org_id
      and (b.status = 'pending' or (b.status = 'sending' and b.claimed_at < now() - interval '10 minutes'))
      and b.attempts < 3
    order by b.created_at, b.job_rev
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  returning a.*;
$$;
revoke all on function public.claim_job_assignment_alerts(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_job_assignment_alerts(uuid, integer) to service_role;
