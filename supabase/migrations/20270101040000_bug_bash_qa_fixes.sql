-- QA fixes for the bug-bash pull request. Forward-only. Dev first. Not production.
--
-- 1. Techs collect payment, so job charges and the job invoice stay visible.
--    Costs and parts cost stay hidden. Lifetime customer totals are unchanged.
-- 2. Warranty start dates use the company time zone (America/Chicago when unset),
--    not the UTC calendar day.

create or replace function public.job_without_money(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  clean jsonb := public.without_costs(value) - 'partsCost';
  item jsonb;
  items_result jsonb := '[]'::jsonb;
begin
  for item in select entry.item_data
    from jsonb_array_elements(coalesce(clean -> 'items', '[]'::jsonb)) as entry(item_data)
  loop
    items_result := items_result || jsonb_build_array(item - 'cost');
  end loop;
  return jsonb_set(clean, '{items}', items_result);
end
$$;

drop policy if exists "techs read job invoices" on public.invoices;
create policy "techs read job invoices" on public.invoices
  for select to authenticated
  using (
    public.my_role(org_id) = 'tech'
    and exists (
      select 1 from public.jobs j
      where j.org_id = invoices.org_id
        and j.id = invoices.data ->> 'jobId'
        and not j.deleted
        and public.tech_may_access_job(j.data)
    )
  );

drop policy if exists "techs edit job invoices" on public.invoices;
create policy "techs edit job invoices" on public.invoices
  for update to authenticated
  using (
    public.my_role(org_id) = 'tech'
    and exists (
      select 1 from public.jobs j
      where j.org_id = invoices.org_id
        and j.id = invoices.data ->> 'jobId'
        and not j.deleted
        and public.tech_may_access_job(j.data)
    )
  )
  with check (
    public.my_role(org_id) = 'tech'
    and exists (
      select 1 from public.jobs j
      where j.org_id = invoices.org_id
        and j.id = invoices.data ->> 'jobId'
        and not j.deleted
        and public.tech_may_access_job(j.data)
    )
  );

create or replace function public.company_time_zone(p_org_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  zone text;
begin
  select nullif(o.settings ->> 'timeZone', '') into zone
  from public.organizations o
  where o.id = p_org_id;
  if zone is null then
    return 'America/Chicago';
  end if;
  begin
    perform now() at time zone zone;
    return zone;
  exception when others then
    return 'America/Chicago';
  end;
end
$$;

create or replace function public.warranty_start_day(p_org_id uuid, p_raw text)
returns date
language plpgsql
stable
set search_path = public
as $$
declare
  zone text := coalesce(public.company_time_zone(p_org_id), 'America/Chicago');
begin
  if p_raw is null or p_raw = '' then
    return null;
  end if;
  if p_raw ~ '^\d{4}-\d{2}-\d{2}$' then
    return p_raw::date;
  end if;
  return (p_raw::timestamptz at time zone zone)::date;
exception when others then
  return substring(p_raw from 1 for 10)::date;
end
$$;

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
  start_day := public.warranty_start_day(p_org_id, start_raw);
  if start_day is null then
    raise exception 'job is not complete' using errcode = '42501';
  end if;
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
