-- Lifecycle guarantees found during Phase 3 adversarial QA.
-- 1. A quote containing a signature is always Approved, even if an older
--    device uploads Draft/Sent afterward.
-- 2. The first signed approval creates exactly one unscheduled job.
-- 3. Customer declines are part of the append-only quote event history.

alter table public.quote_events drop constraint quote_events_type_check;
alter table public.quote_events add constraint quote_events_type_check
  check (type in ('sent', 'viewed', 'approved', 'declined', 'emailed', 'agreement', 'notified'));

create or replace function public.keep_approval()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if jsonb_typeof(old.data -> 'approval') = 'object'
     and coalesce(jsonb_typeof(new.data -> 'approval'), 'null') <> 'object' then
    new.data := jsonb_set(new.data, '{approval}', old.data -> 'approval');
  end if;

  -- Signed always wins over any stale or manually selected status.
  if jsonb_typeof(new.data -> 'approval') = 'object' then
    new.data := jsonb_set(new.data, '{status}', '"approved"');
    new.data := new.data - 'declinedAt';
  end if;
  return new;
end
$$;

create or replace function public.keep_decline()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Old clients do not know about declinedAt. Preserve a customer decline when
  -- they upload a stale Draft/Sent copy. A current owner can explicitly reopen
  -- by sending declinedAt: null. A signature always wins.
  if jsonb_typeof(old.data -> 'declinedAt') = 'string'
     and coalesce(jsonb_typeof(new.data -> 'approval'), 'null') <> 'object'
     and not (new.data ? 'declinedAt') then
    new.data := jsonb_set(new.data, '{declinedAt}', old.data -> 'declinedAt');
    new.data := jsonb_set(new.data, '{status}', '"declined"');
  end if;
  return new;
end
$$;

drop trigger if exists b_keep_decline on public.quotes;
create trigger b_keep_decline before update on public.quotes
  for each row execute function public.keep_decline();

create or replace function public.auto_job_for_approval()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  approval jsonb;
  chosen jsonb;
  extras jsonb;
  items jsonb;
  option_label text;
  job_data jsonb;
begin
  if jsonb_typeof(new.data -> 'approval') <> 'object' then return new; end if;

  -- A manually created job for this quote already satisfies the requirement.
  if exists (
    select 1 from public.jobs
    where org_id = new.org_id and not deleted and status <> 'cancelled' and data ->> 'quoteId' = new.id
  ) then return new; end if;

  approval := new.data -> 'approval';
  select value into chosen
  from jsonb_array_elements(coalesce(new.data -> 'options', '[]'::jsonb)) value
  where value ->> 'id' = approval ->> 'optionId'
  limit 1;
  if chosen is null then return new; end if;

  select coalesce(jsonb_agg(
    (extra - 'selected') || jsonb_build_object(
      'id', coalesce(nullif(extra ->> 'id', ''), gen_random_uuid()::text),
      'qty', 1
    )
  ), '[]'::jsonb) into extras
  from jsonb_array_elements(coalesce(new.data -> 'addOns', '[]'::jsonb)) extra
  where coalesce(approval -> 'addOnIds', '[]'::jsonb) ? (extra ->> 'id');

  items := coalesce(chosen -> 'items', '[]'::jsonb) || extras;
  option_label := concat_ws(' · ', nullif(chosen ->> 'tier', ''), nullif(chosen ->> 'name', ''));
  job_data := jsonb_strip_nulls(jsonb_build_object(
    'id', 'j_' || new.id,
    'createdAt', clock_timestamp(),
    'updatedAt', clock_timestamp(),
    'status', 'scheduled',
    'customer', coalesce(new.data -> 'customer', '{}'::jsonb),
    'customerId', new.data ->> 'customerId',
    'serviceAddress', coalesce(new.data -> 'customer' ->> 'address', ''),
    'description', concat_ws(': ', nullif(new.data ->> 'title', ''), nullif(option_label, '')),
    'items', items,
    'scheduledDate', '',
    'arrivalWindow', '',
    'assigneeId', '',
    'assigneeName', '',
    'quoteId', new.id,
    'equipmentId', new.data ->> 'equipmentId'
  ));

  insert into public.jobs (org_id, id, data, deleted, created_by, updated_by)
  values (new.org_id, 'j_' || new.id, job_data, false, coalesce(new.updated_by, new.created_by), coalesce(new.updated_by, new.created_by))
  on conflict on constraint jobs_pkey do update
    set data = excluded.data, deleted = false, updated_by = excluded.updated_by
    where jobs.deleted or jobs.status = 'cancelled';
  return new;
end
$$;

drop trigger if exists auto_job_after_approval on public.quotes;
create trigger auto_job_after_approval
  after insert or update on public.quotes
  for each row execute function public.auto_job_for_approval();

-- Repair any previously signed-but-Draft quote and create its missing job.
update public.quotes
set data = jsonb_set(data, '{status}', '"approved"')
where jsonb_typeof(data -> 'approval') = 'object'
  and (data ->> 'status' <> 'approved'
       or not exists (
         select 1 from public.jobs
         where jobs.org_id = quotes.org_id and not jobs.deleted and jobs.data ->> 'quoteId' = quotes.id
       ));
