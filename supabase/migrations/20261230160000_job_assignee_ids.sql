-- Multiple equal assignees on a job. Jobs still store assigneeId /
-- assigneeName as the first person so older clients keep working. New
-- writes also store assigneeIds / assigneeNames.
--
-- Show this SQL in the pull request before it runs. Apply to the dev
-- project first (cotooydvktvngmtwahmg). Never apply to production unless
-- Andrew says so. Do not apply this from the pull request itself.
-- No backfill: readers treat a missing assigneeIds as the old single field.

-- ---------------------------------------------------------------- helpers
create or replace function public.job_assignee_ids(data jsonb)
returns text[]
language plpgsql
immutable
set search_path = public
as $$
declare
  ids text[] := '{}';
  legacy text := btrim(coalesce(data ->> 'assigneeId', ''));
  item text;
begin
  if data is null then
    return '{}';
  end if;
  if jsonb_typeof(data -> 'assigneeIds') = 'array' then
    for item in
      select btrim(value)
      from jsonb_array_elements_text(data -> 'assigneeIds') as t(value)
    loop
      if item <> '' and not (item = any(ids)) then
        ids := ids || item;
      end if;
    end loop;
    -- An older client may change only assigneeId and leave a stale array.
    if legacy <> '' and not (legacy = any(ids)) then
      ids := ids || legacy;
    end if;
    return ids;
  end if;
  if legacy <> '' then
    return array[legacy];
  end if;
  return '{}';
end
$$;

create or replace function public.job_is_unassigned(data jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select cardinality(public.job_assignee_ids(data)) = 0
$$;

create or replace function public.tech_may_access_job(data jsonb)
returns boolean
language sql
stable
set search_path = public
as $$
  select public.job_is_unassigned(data)
      or (auth.uid() is not null and auth.uid()::text = any(public.job_assignee_ids(data)))
$$;

revoke all on function public.job_assignee_ids(jsonb) from public, anon;
revoke all on function public.job_is_unassigned(jsonb) from public, anon;
revoke all on function public.tech_may_access_job(jsonb) from public, anon;
grant execute on function public.job_assignee_ids(jsonb) to authenticated, service_role;
grant execute on function public.job_is_unassigned(jsonb) to authenticated, service_role;
grant execute on function public.tech_may_access_job(jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------- tech job access
create or replace function public.tech_job_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, updated_at timestamptz, rev bigint)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select j.id, public.job_without_money(j.data), j.deleted, j.updated_at, j.rev
    from public.jobs j
    where j.org_id = p_org_id
      and public.tech_may_access_job(j.data)
      and (p_since is null or j.updated_at >= p_since)
    order by j.updated_at limit 1000;
end
$$;

create or replace function public.tech_upsert_job(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
returns table (id text, rev bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
  old_ids text[];
  new_ids text[];
  next_status text;
  me text := coalesce(auth.uid()::text, '');
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  new_ids := public.job_assignee_ids(p_data);
  select j.data, j.rev into old_data, old_rev from public.jobs j where j.org_id = p_org_id and j.id = p_id for update;
  if old_data is not null and not public.tech_may_access_job(old_data) then
    raise exception 'not assigned to this job' using errcode = '42501';
  end if;
  old_ids := case when old_data is null then '{}'::text[] else public.job_assignee_ids(old_data) end;
  if old_data is not null and cardinality(old_ids) > 1 then
    -- Several people already on the job: a tech cannot change the crew.
    if not (
      cardinality(new_ids) = cardinality(old_ids)
      and new_ids <@ old_ids
      and old_ids <@ new_ids
    ) then
      raise exception 'not assigned to this job' using errcode = '42501';
    end if;
  else
    -- New job, unassigned, or only this tech: next crew is empty or just this tech.
    if cardinality(new_ids) > 0 and (cardinality(new_ids) <> 1 or new_ids[1] <> me) then
      raise exception 'not assigned to this job' using errcode = '42501';
    end if;
  end if;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then return; end if;
  clean := case when old_data is null then public.job_without_money(p_data) else public.merge_job_private(old_data, p_data) end;
  -- Keep the saved crew when several people are on the job.
  if old_data is not null and cardinality(old_ids) > 1 then
    clean := clean || jsonb_build_object(
      'assigneeIds', coalesce(old_data -> 'assigneeIds', to_jsonb(old_ids)),
      'assigneeNames', coalesce(old_data -> 'assigneeNames', '[]'::jsonb),
      'assigneeId', coalesce(old_data ->> 'assigneeId', old_ids[1]),
      'assigneeName', coalesce(old_data ->> 'assigneeName', '')
    );
  end if;
  next_status := clean ->> 'status';
  if next_status not in ('scheduled', 'in_progress', 'completed', 'cancelled') then
    clean := jsonb_set(clean, '{status}', to_jsonb(coalesce(old_data ->> 'status', 'scheduled')));
  end if;
  insert into public.jobs (org_id, id, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, clean, false, auth.uid(), auth.uid())
  on conflict on constraint jobs_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select j.id, j.rev from public.jobs j where j.org_id = p_org_id and j.id = p_id;
end
$$;

create or replace function public.tech_delete_jobs(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.jobs set deleted = true
    where org_id = p_org_id and id = any(p_ids)
      and public.tech_may_access_job(data);
end
$$;

-- Warranty insert: same assignee rule as tech_upsert_job.
create or replace function public.warranty_record_for_tech_insert(p_org_id uuid, p_id text, p_data jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  job_id text := coalesce(p_data ->> 'jobId', '');
  job jsonb;
  start_raw text;
  start_day date;
  built jsonb;
  result jsonb;
  created_at text;
  updated_at text;
  customer jsonb;
begin
  if job_id = '' or p_id is distinct from ('w_' || job_id) then
    raise exception 'warranty record must match its job' using errcode = '42501';
  end if;
  select j.data into job
  from public.jobs j
  where j.org_id = p_org_id and j.id = job_id and not j.deleted;
  if job is null or not public.tech_may_access_job(job) then
    raise exception 'not assigned to this job' using errcode = '42501';
  end if;
  if coalesce(job ->> 'status', '') not in ('completed', 'invoiced', 'paid') then
    raise exception 'job is not complete' using errcode = '42501';
  end if;
  start_raw := coalesce(nullif(job ->> 'completedAt', ''), nullif(job ->> 'updatedAt', ''));
  if start_raw is null or substring(start_raw from 1 for 10) !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'job is not complete' using errcode = '42501';
  end if;
  start_day := substring(start_raw from 1 for 10)::date;
  built := public.warranty_components_for_job(p_org_id, job, start_day);
  if jsonb_array_length(coalesce(built -> 'components', '[]'::jsonb)) = 0 then
    raise exception 'job has no warrantable parts' using errcode = '42501';
  end if;

  if jsonb_typeof(job -> 'customer') = 'object' then
    customer := job -> 'customer';
  else
    customer := '{}'::jsonb;
  end if;
  if coalesce(p_data ->> 'createdAt', '') ~ '^\d{4}-\d{2}-\d{2}T' then
    created_at := p_data ->> 'createdAt';
  else
    created_at := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  end if;
  if coalesce(p_data ->> 'updatedAt', '') ~ '^\d{4}-\d{2}-\d{2}T' then
    updated_at := p_data ->> 'updatedAt';
  else
    updated_at := created_at;
  end if;

  result := jsonb_build_object(
    'id', p_id,
    'source', 'job',
    'jobId', job_id,
    'customer', customer,
    'serviceAddress', coalesce(job ->> 'serviceAddress', ''),
    'startDate', to_char(start_day, 'YYYY-MM-DD'),
    'components', built -> 'components',
    'claims', public.warranty_claims_for_tech_insert(p_data -> 'claims'),
    'createdAt', created_at,
    'updatedAt', updated_at
  );
  if coalesce(job ->> 'quoteId', '') <> '' then
    result := result || jsonb_build_object('quoteId', job ->> 'quoteId');
  end if;
  if coalesce(job ->> 'invoiceId', '') <> '' then
    result := result || jsonb_build_object('invoiceId', job ->> 'invoiceId');
  end if;
  if coalesce(job ->> 'customerId', '') <> '' then
    result := result || jsonb_build_object('customerId', job ->> 'customerId');
  end if;
  if coalesce(job ->> 'equipmentId', '') <> '' then
    result := result || jsonb_build_object('equipmentId', job ->> 'equipmentId');
  end if;
  if coalesce(built ->> 'optionName', '') <> '' then
    result := result || jsonb_build_object('optionName', built ->> 'optionName');
  end if;
  if coalesce(built ->> 'notes', '') <> '' then
    result := result || jsonb_build_object('notes', built ->> 'notes');
  end if;
  return result;
end
$$;

-- ---------------------------------------------------------------- claim
drop index if exists jobs_open_unassigned_idx;
create index jobs_open_unassigned_idx
  on public.jobs (org_id, scheduled_date)
  where deleted = false and public.job_is_unassigned(data);

create or replace function public.list_open_jobs(p_org_id uuid)
returns table (id text, data jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organizations o
    where o.id = p_org_id and o.tech_claim_enabled
  ) then
    return;
  end if;
  return query
    select j.id, public.job_without_money(j.data)
    from public.jobs j
    where j.org_id = p_org_id
      and j.deleted = false
      and public.job_is_unassigned(j.data)
      and coalesce(j.data ->> 'status', '') not in ('completed', 'invoiced', 'paid', 'cancelled')
    order by
      case when coalesce(j.scheduled_date, '') = '' then 1 else 0 end,
      coalesce(j.scheduled_date, ''),
      j.id
    limit 200;
end
$$;

create or replace function public.claim_open_job(p_org_id uuid, p_job_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_n integer;
  v_row public.jobs%rowtype;
begin
  if v_user is null or public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_job_id is null or length(btrim(p_job_id)) = 0 or length(p_job_id) > 64 then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.organizations o
    where o.id = p_org_id and o.tech_claim_enabled
  ) then
    raise exception 'claiming is off' using errcode = '42501';
  end if;

  select m.display_name into v_name
  from public.members m
  where m.org_id = p_org_id and m.user_id = v_user and m.active;

  select j.* into v_row
  from public.jobs j
  where j.org_id = p_org_id and j.id = p_job_id
  for update;

  if not found or v_row.deleted then
    raise exception 'not found' using errcode = 'P0002';
  end if;

  update public.jobs j
  set data = j.data
        || jsonb_build_object(
          'assigneeId', v_user::text,
          'assigneeName', btrim(coalesce(v_name, '')),
          'assigneeIds', jsonb_build_array(v_user::text),
          'assigneeNames', jsonb_build_array(btrim(coalesce(v_name, '')))
        )
  where j.org_id = p_org_id
    and j.id = p_job_id
    and j.deleted = false
    and public.job_is_unassigned(j.data)
    and coalesce(j.data ->> 'status', '') not in ('completed', 'invoiced', 'paid', 'cancelled');

  get diagnostics v_n = row_count;
  if v_n = 1 then
    return public.job_without_money(
      (select j.data from public.jobs j where j.org_id = p_org_id and j.id = p_job_id)
    );
  end if;

  if v_user::text = any(public.job_assignee_ids(v_row.data)) then
    return public.job_without_money(v_row.data);
  end if;
  if not public.job_is_unassigned(v_row.data) then
    raise exception 'Someone already grabbed this job' using errcode = 'P0001';
  end if;
  raise exception 'not open' using errcode = 'P0002';
end
$$;

-- ---------------------------------------------------------------- assignment alerts
-- One save can add several techs, so the row key includes the assignee.
alter table public.job_assignment_alerts drop constraint if exists job_assignment_alerts_pkey;
alter table public.job_assignment_alerts
  add constraint job_assignment_alerts_pkey primary key (org_id, job_id, job_rev, assignee_id);

create or replace function public.record_job_assignment()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  now_ids text[] := public.job_assignee_ids(new.data);
  was_ids text[] := '{}';
  now_id text;
begin
  if new.deleted or coalesce(new.data ->> 'status', '') = 'cancelled' then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    was_ids := public.job_assignee_ids(old.data);
  end if;
  if new.updated_by is not null and exists (
    select 1 from public.members m
    where m.org_id = new.org_id and m.user_id = new.updated_by and m.role = 'tech'
  ) then return null; end if;

  foreach now_id in array now_ids loop
    if now_id = '' then continue; end if;
    if now_id = any(was_ids) then continue; end if;
    if new.updated_by is not null and new.updated_by::text = now_id then continue; end if;
    insert into public.job_assignment_alerts (org_id, job_id, job_rev, assignee_id, assigned_by)
    values (new.org_id, new.id, new.rev, now_id, new.updated_by)
    on conflict do nothing;
  end loop;
  return null;
end
$$;

create or replace function public.claim_job_assignment_alerts(p_org_id uuid, p_limit integer default 25)
returns setof public.job_assignment_alerts
language sql security definer
set search_path = public
as $$
  update public.job_assignment_alerts a
  set status = 'sending', attempts = a.attempts + 1, claimed_at = now()
  where (a.org_id, a.job_id, a.job_rev, a.assignee_id) in (
    select b.org_id, b.job_id, b.job_rev, b.assignee_id from public.job_assignment_alerts b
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

revoke execute on function public.tech_job_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_upsert_job(uuid, text, jsonb, bigint) from public, anon;
revoke execute on function public.tech_delete_jobs(uuid, text[]) from public, anon;
grant execute on function public.tech_job_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_upsert_job(uuid, text, jsonb, bigint) to authenticated;
grant execute on function public.tech_delete_jobs(uuid, text[]) to authenticated;
