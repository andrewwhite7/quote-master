-- Optional parts / materials cost. Matches the existing money model:
-- prices and costs live as dollar amounts inside each row's JSON `data`
-- (`price`, `cost`), not as integer cents and not as separate SQL price columns.
--
-- Catalog items already store optional `cost` (unit cost). Line items on
-- quotes, jobs, and invoices copy that value and may override it. Jobs may
-- also store an optional one-off `partsCost` for materials that are not on
-- a line. Missing / null cost keeps working: reports treat it as "not entered".
--
-- Generated columns expose those JSON values for reporting. They stay NULL
-- when the JSON field is absent. Check constraints reject a negative amount.
-- Techs never receive `cost` or `partsCost`: without_costs and the job
-- sanitizer strip both. Idempotent: safe to run more than once.

create or replace function public.json_dollar_amount(value jsonb)
returns numeric
language sql
immutable
set search_path = public
as $$
  select case
    when value is null then null
    when jsonb_typeof(value) = 'null' then null
    when jsonb_typeof(value) = 'number' then (value #>> '{}')::numeric
    when jsonb_typeof(value) = 'string'
      and (value #>> '{}') ~ '^[0-9]+(\.[0-9]+)?$'
      then (value #>> '{}')::numeric
    else null
  end
$$;

revoke all on function public.json_dollar_amount(jsonb) from public, anon;
-- Authenticated owners/admins write catalog rows directly. Generated columns
-- call this helper as the inserting role, so authenticated must be able to run it.
grant execute on function public.json_dollar_amount(jsonb) to authenticated, service_role;

comment on function public.json_dollar_amount(jsonb) is
  'Parse an optional dollar amount from JSON. NULL when missing or not a non-negative number.';

-- Catalog unit cost, generated from data.cost (dollars). NULL = not entered.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'catalog_items' and column_name = 'unit_cost'
  ) then
    alter table public.catalog_items
      add column unit_cost numeric
      generated always as (public.json_dollar_amount(data -> 'cost')) stored;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'catalog_items_unit_cost_nonneg'
  ) then
    alter table public.catalog_items
      add constraint catalog_items_unit_cost_nonneg
      check (unit_cost is null or unit_cost >= 0);
  end if;
end
$$;

comment on column public.catalog_items.unit_cost is
  'Optional unit cost in dollars, copied from data.cost. NULL when the pricebook item has no cost.';

-- Job-level one-off parts / materials cost, generated from data.partsCost.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'jobs' and column_name = 'parts_cost'
  ) then
    alter table public.jobs
      add column parts_cost numeric
      generated always as (public.json_dollar_amount(data -> 'partsCost')) stored;
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'jobs_parts_cost_nonneg'
  ) then
    alter table public.jobs
      add constraint jobs_parts_cost_nonneg
      check (parts_cost is null or parts_cost >= 0);
  end if;
end
$$;

comment on column public.jobs.parts_cost is
  'Optional one-off parts/materials cost in dollars from data.partsCost. NULL when not entered.';

-- Reject a negative cost anywhere in a JSON document (catalog, quote, job, invoice).
create or replace function public.json_costs_nonnegative(value jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  child jsonb;
  amount numeric;
begin
  if value is null then return true; end if;
  case jsonb_typeof(value)
    when 'object' then
      if value ? 'cost' then
        amount := public.json_dollar_amount(value -> 'cost');
        if value -> 'cost' is not null
           and jsonb_typeof(value -> 'cost') <> 'null'
           and (amount is null or amount < 0) then
          return false;
        end if;
      end if;
      if value ? 'partsCost' then
        amount := public.json_dollar_amount(value -> 'partsCost');
        if value -> 'partsCost' is not null
           and jsonb_typeof(value -> 'partsCost') <> 'null'
           and (amount is null or amount < 0) then
          return false;
        end if;
      end if;
      for child in select val from jsonb_each(value) as entry(key, val) loop
        if not public.json_costs_nonnegative(child) then return false; end if;
      end loop;
    when 'array' then
      for child in select val from jsonb_array_elements(value) as entry(val) loop
        if not public.json_costs_nonnegative(child) then return false; end if;
      end loop;
    else
      null;
  end case;
  return true;
end
$$;

revoke all on function public.json_costs_nonnegative(jsonb) from public, anon;
grant execute on function public.json_costs_nonnegative(jsonb) to authenticated, service_role;

-- SECURITY DEFINER so the trigger can validate cost even if a future grant
-- change hides the helper from the writing role. search_path is pinned.
create or replace function public.enforce_json_costs_nonnegative()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.json_costs_nonnegative(new.data) then
    raise exception 'cost must be zero or more' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function public.enforce_json_costs_nonnegative() from public, anon;
grant execute on function public.enforce_json_costs_nonnegative() to authenticated, service_role;

drop trigger if exists catalog_costs_nonnegative on public.catalog_items;
create trigger catalog_costs_nonnegative
  before insert or update of data on public.catalog_items
  for each row execute function public.enforce_json_costs_nonnegative();

drop trigger if exists quote_costs_nonnegative on public.quotes;
create trigger quote_costs_nonnegative
  before insert or update of data on public.quotes
  for each row execute function public.enforce_json_costs_nonnegative();

drop trigger if exists job_costs_nonnegative on public.jobs;
create trigger job_costs_nonnegative
  before insert or update of data on public.jobs
  for each row execute function public.enforce_json_costs_nonnegative();

drop trigger if exists invoice_costs_nonnegative on public.invoices;
create trigger invoice_costs_nonnegative
  before insert or update of data on public.invoices
  for each row execute function public.enforce_json_costs_nonnegative();

-- Techs never see cost or partsCost. Existing cost stripping stays; partsCost
-- is added to the same walk so a nested field cannot leak.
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
      into result from jsonb_each(value) as entry(key, val)
      where key <> 'cost' and key <> 'partsCost';
    when 'array' then
      select coalesce(jsonb_agg(public.without_costs(val)), '[]'::jsonb)
      into result from jsonb_array_elements(value) as entry(val);
    else result := value;
  end case;
  return result;
end
$$;

-- Latest job sanitizer (from 20261220100000_hcp_jobs.sql), plus partsCost.
create or replace function public.job_without_money(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  clean jsonb := public.without_costs(value) - 'invoiceId' - 'historical' - 'partsCost';
  item jsonb;
  items_result jsonb := '[]'::jsonb;
begin
  for item in select entry.item_data
    from jsonb_array_elements(coalesce(clean -> 'items', '[]'::jsonb)) as entry(item_data)
  loop
    items_result := items_result || jsonb_build_array((item - 'cost' - 'discount') || jsonb_build_object('price', 0));
  end loop;
  return jsonb_set(clean, '{items}', items_result);
end
$$;

-- Keep the office partsCost when a tech writes a sanitized job copy.
create or replace function public.merge_job_private(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb := public.job_without_money(new_data);
begin
  result := jsonb_set(result, '{items}', public.merge_line_private(old_data -> 'items', result -> 'items', true));
  if old_data ? 'invoiceId' then result := result || jsonb_build_object('invoiceId', old_data -> 'invoiceId'); end if;
  if old_data ? 'historical' then result := result || jsonb_build_object('historical', old_data -> 'historical'); end if;
  if old_data ? 'partsCost' then result := result || jsonb_build_object('partsCost', old_data -> 'partsCost'); end if;
  return result;
end
$$;
