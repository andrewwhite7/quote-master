-- Approval needs one active job. A cancelled or soft-deleted canonical job
-- must not prevent recreation; an existing active linked job still prevents a
-- duplicate.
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
