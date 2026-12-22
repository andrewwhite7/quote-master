-- Job finished notifications (notifications v1, slices 4 and 5).
-- A jobs trigger records the first completion; the server sends one email.
-- Job finished and the Google review button are the same message.
--
-- Show this SQL in the pull request before it runs. Apply to the dev project
-- first (cotooydvktvngmtwahmg). Never apply to production unless Andrew says so.
-- No backfill: jobs already completed send nothing on deploy.

create function public.job_status_finished(p_status text)
returns boolean
language sql
immutable
as $$
  select p_status in ('completed', 'invoiced', 'paid')
$$;

-- AFTER trigger: only rows that were really written get here (a stale upload
-- dropped by check_rev never fires it). First entry into completed, invoiced,
-- or paid on a live, non-historical job writes one pending row.
create function public.record_job_finished_notification()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  now_status text := coalesce(new.data ->> 'status', '');
  was_finished boolean := false;
  historical boolean := jsonb_typeof(new.data -> 'historical') = 'object';
begin
  if new.deleted or historical then
    return null;
  end if;
  if not public.job_status_finished(now_status) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    was_finished := (not old.deleted)
      and public.job_status_finished(coalesce(old.data ->> 'status', ''));
    if was_finished then
      return null;
    end if;
  end if;
  insert into public.customer_notifications (org_id, job_id, kind, schedule_key)
  values (new.org_id, new.id, 'job_finished', '')
  on conflict do nothing;
  return null;
end
$$;

create trigger z_job_finished_notification
  after insert or update on public.jobs
  for each row execute function public.record_job_finished_notification();

-- Claim only job_finished rows so a later day-before or booked worker cannot
-- lose its pending mail to this sender. Same atomic claim as slice 1.
create function public.claim_job_finished_notifications(p_org_id uuid, p_limit integer default 25)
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
      and b.kind = 'job_finished'
      and (b.status = 'pending' or (b.status = 'sending' and b.claimed_at < now() - interval '10 minutes'))
      and b.attempts < 3
    order by b.created_at, b.job_id
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  returning a.*;
$$;

revoke all on function public.job_status_finished(text) from public, anon, authenticated;
revoke all on function public.record_job_finished_notification() from public, anon, authenticated;
revoke all on function public.claim_job_finished_notifications(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_job_finished_notifications(uuid, integer) to service_role;
