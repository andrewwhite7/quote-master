-- Follow-up for environments where 20261206120000 was already applied while
-- Phase 3 QA was still being implemented. Everything here is idempotent.

create or replace function public.keep_decline()
returns trigger
language plpgsql
set search_path = public
as $$
begin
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

update public.quotes
set data = jsonb_set(data, '{status}', '"approved"')
where jsonb_typeof(data -> 'approval') = 'object'
  and (data ->> 'status' <> 'approved'
       or not exists (
         select 1 from public.jobs
         where jobs.org_id = quotes.org_id and not jobs.deleted and jobs.data ->> 'quoteId' = quotes.id
       ));

-- Techs receive the customer-facing pricebook needed to prepare quotes, but
-- never raw cost or margin data. Owners/admins keep direct table access.
create or replace function public.without_costs(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb;
begin
  if value is null then return null; end if;
  case jsonb_typeof(value)
    when 'object' then
      select coalesce(jsonb_object_agg(key, public.without_costs(val)), '{}'::jsonb)
      into result from jsonb_each(value) as entry(key, val) where key <> 'cost';
    when 'array' then
      select coalesce(jsonb_agg(public.without_costs(val)), '[]'::jsonb)
      into result from jsonb_array_elements(value) as entry(val);
    else result := value;
  end case;
  return result;
end
$$;

create or replace function public.tech_catalog_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, "position" integer, updated_at timestamptz)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is null then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select c.id, public.without_costs(c.data), c.deleted, c.position, c.updated_at
    from public.catalog_items c
    where c.org_id = p_org_id and (p_since is null or c.updated_at >= p_since)
    order by c.updated_at limit 1000;
end
$$;

create or replace function public.tech_template_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, "position" integer, updated_at timestamptz)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is null then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select t.id, public.without_costs(t.data), t.deleted, t.position, t.updated_at
    from public.templates t
    where t.org_id = p_org_id and (p_since is null or t.updated_at >= p_since)
    order by t.updated_at limit 1000;
end
$$;

revoke execute on function public.without_costs(jsonb) from public, anon, authenticated;
revoke execute on function public.tech_catalog_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_template_rows(uuid, timestamptz) from public, anon;
grant execute on function public.tech_catalog_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_template_rows(uuid, timestamptz) to authenticated;

drop policy if exists "members read pricebook" on public.catalog_items;
drop policy if exists "members read templates" on public.templates;
create policy "owners admins read pricebook" on public.catalog_items
  for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins read templates" on public.templates
  for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
