-- Follow-up to 20261209120000_warranty_register.sql, which is already
-- applied on the dev database. Do not edit that file. This migration
-- replaces the warranty tech functions and adds the policies and trigger
-- that keep a tech from writing terms.
--
-- Not applied by the change that added this file. Apply it only after
-- review.

-- ------------------------------------------------------------------ terms
-- Calendar months, clamping the day the way the app's addMonthsDayKey does
-- (31 Jan + 1 month = 28 Feb, or 29 in a leap year).
create or replace function public.warranty_add_months(p_day date, p_months integer)
returns date
language sql
immutable
set search_path = public
as $$
  select (p_day + make_interval(months => p_months))::date
$$;

-- "Lifetime …" → {"months": null}. "5-year …" → {"months": 60}.
-- No match → null (the caller treats that as "no term stated").
create or replace function public.warranty_months_from_text(p_text text)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  src text := lower(coalesce(p_text, ''));
  y text;
  m text;
begin
  if btrim(src) = '' then
    return null;
  end if;
  if src ~ 'lifetime' then
    return '{"months":null}'::jsonb;
  end if;
  y := substring(src from '(\d+(?:\.\d+)?)\s*-?\s*years?(?:\M|$)');
  if y is not null then
    return jsonb_build_object('months', round(y::numeric * 12)::integer);
  end if;
  m := substring(src from '(\d+)\s*-?\s*months?(?:\M|$)');
  if m is not null then
    return jsonb_build_object('months', m::integer);
  end if;
  return null;
end
$$;

-- Which component categories one job line installs. Same order and rules
-- as mapLineCategories in app/utils/warranty.ts.
create or replace function public.warranty_line_categories(p_line jsonb)
returns text[]
language plpgsql
immutable
set search_path = public
as $$
declare
  item_id text := coalesce(p_line ->> 'catalogId', '');
  item_name text := lower(coalesce(p_line ->> 'name', ''));
begin
  if item_id in (
    'opn-lab', 'opn-minor', 'opn-major', 'opn-prog',
    'hw-cd', 'hw-br', 'hw-bb', 'hw-ta', 'hw-ws',
    'door-lab', 'door-haul', 'door-haul-1', 'diag', 'tune-add', 'tune-std', 'club-yr', 'after-hours'
  ) or item_name ~ '\m(labor|diagnostic|tune-?up|haul|club|programming|service call|repair)\M' then
    return '{}';
  end if;
  if position('strut' in item_name) > 0 then return array['strut']; end if;
  if item_id like 'opn-%' or position('opener' in item_name) > 0 then return array['opener']; end if;
  if item_id in ('door-16x7', 'door-8x7') then return array['door']; end if;
  if item_id in ('spr-1', 'spr-2', 'spr-3', 'spr-heavy') or position('spring' in item_name) > 0 then
    return array['springs'];
  end if;
  if item_id = 'rollers' or position('roller' in item_name) > 0 then return array['rollers']; end if;
  if item_name ~ 'cables?\s*(\+|&|\mand\M)\s*drums?' then return array['cables', 'drums']; end if;
  if position('drum' in item_name) > 0 then return array['drums']; end if;
  if position('cable' in item_name) > 0 then return array['cables']; end if;
  if position('bearing' in item_name) > 0 then return array['bearings']; end if;
  if position('hinge' in item_name) > 0 or position('quiet kit' in item_name) > 0 then return array['hinges']; end if;
  if position('tube' in item_name) > 0 or position('shaft' in item_name) > 0 then return array['tube']; end if;
  return '{}';
end
$$;

-- The sold term for one line and category. Null when nothing was stated.
-- {"months": null} is a stated lifetime term. {"months": 0} is explicitly
-- no coverage. Line, then the option's structured terms (with the
-- springs-only inheritance), then the pricebook item, then warranty text.
create or replace function public.warranty_resolve_term(
  p_org_id uuid,
  p_line jsonb,
  p_category text,
  p_terms jsonb,
  p_option_warranty text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  fam jsonb;
  fam_found boolean := false;
  item jsonb;
  parsed jsonb;
begin
  if p_line ? 'warrantyMonths' then
    if jsonb_typeof(p_line -> 'warrantyMonths') = 'null' then
      return '{"months":null}'::jsonb;
    elsif jsonb_typeof(p_line -> 'warrantyMonths') = 'number' then
      return jsonb_build_object('months', round((p_line ->> 'warrantyMonths')::numeric)::integer);
    end if;
  end if;

  if p_category = 'springs' then
    if p_terms ? 'springs' then fam := p_terms -> 'springs'; fam_found := true; end if;
  elsif p_category = 'rollers' then
    if p_terms ? 'rollers' then fam := p_terms -> 'rollers'; fam_found := true;
    elsif p_terms ? 'parts' then fam := p_terms -> 'parts'; fam_found := true;
    end if;
  else
    if p_terms ? 'parts' then fam := p_terms -> 'parts'; fam_found := true; end if;
  end if;
  if not fam_found and not (p_terms ? 'parts') and (p_terms ? 'springs') then
    fam := p_terms -> 'springs';
    fam_found := true;
  end if;
  if fam_found then
    if jsonb_typeof(fam) = 'null' then
      return '{"months":null}'::jsonb;
    elsif jsonb_typeof(fam) = 'number' then
      return jsonb_build_object('months', round((fam #>> '{}')::numeric)::integer);
    end if;
  end if;

  if coalesce(p_line ->> 'catalogId', '') <> '' then
    select c.data into item
    from public.catalog_items c
    where c.org_id = p_org_id and c.id = p_line ->> 'catalogId' and not c.deleted;
    if item is not null and item ? 'warrantyMonths' then
      if jsonb_typeof(item -> 'warrantyMonths') = 'null' then
        return '{"months":null}'::jsonb;
      elsif jsonb_typeof(item -> 'warrantyMonths') = 'number' then
        return jsonb_build_object('months', round((item ->> 'warrantyMonths')::numeric)::integer);
      end if;
    end if;
    parsed := public.warranty_months_from_text(item ->> 'warranty');
    if parsed is not null then return parsed; end if;
  end if;

  if p_category = 'springs' then
    parsed := public.warranty_months_from_text(p_option_warranty);
    if parsed is not null then return parsed; end if;
  end if;
  return null;
end
$$;

create or replace function public.warranty_component_strength(p_component jsonb)
returns integer
language sql
immutable
set search_path = public
as $$
  select case
    when p_component ->> 'coverage' = 'none' then -1
    when p_component ->> 'coverage' = 'manufacturer' then 0
    when p_component -> 'termMonths' = 'null'::jsonb or p_component ->> 'lifetime' = 'true' then 2147483647
    else coalesce((p_component ->> 'termMonths')::integer, 0)
  end
$$;

-- Components for a job, rebuilt from the job, its quote and the pricebook.
-- The device's component list is not an input.
create or replace function public.warranty_components_for_job(p_org_id uuid, p_job jsonb, p_start date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  quote_data jsonb;
  option_data jsonb;
  terms jsonb := '{}'::jsonb;
  line jsonb;
  categories text[];
  category text;
  term jsonb;
  months integer;
  qty numeric;
  base jsonb;
  component jsonb;
  components jsonb := '[]'::jsonb;
  notes text[] := array[]::text[];
  note text;
  found_idx integer;
  i integer;
begin
  if coalesce(p_job ->> 'quoteId', '') <> '' then
    select q.data into quote_data
    from public.quotes q
    where q.org_id = p_org_id and q.id = p_job ->> 'quoteId' and not q.deleted;
  end if;
  if quote_data is not null then
    if quote_data ? 'approval' and jsonb_typeof(quote_data -> 'approval') = 'object' then
      select o into option_data
      from jsonb_array_elements(coalesce(quote_data -> 'options', '[]'::jsonb)) o
      where o ->> 'id' = quote_data -> 'approval' ->> 'optionId'
      limit 1;
    elsif jsonb_array_length(coalesce(quote_data -> 'options', '[]'::jsonb)) = 1 then
      option_data := quote_data -> 'options' -> 0;
    end if;
    if option_data is not null and option_data ? 'warrantyTerms' and jsonb_typeof(option_data -> 'warrantyTerms') = 'object' then
      terms := option_data -> 'warrantyTerms';
    end if;
  end if;

  for line in select entry.item_data
    from jsonb_array_elements(coalesce(p_job -> 'items', '[]'::jsonb)) as entry(item_data)
  loop
    categories := public.warranty_line_categories(line);
    if cardinality(categories) = 0 then continue; end if;
    if 'springs' = any(categories) then
      if coalesce(line ->> 'qty', '') ~ '^[0-9]+(\.[0-9]+)?$' then
        qty := (line ->> 'qty')::numeric;
      else
        qty := 1;
      end if;
      if qty = 0 then qty := 1; end if;
      if qty >= 2 then
        note := 'Springs line qty 2 or more — verify whether this covered two doors.';
        if not (note = any(notes)) then notes := notes || note; end if;
      end if;
    end if;
    foreach category in array categories loop
      base := jsonb_build_object(
        'key', category,
        'category', category,
        'label', coalesce(line ->> 'name', '')
      );
      if coalesce(line ->> 'catalogId', '') <> '' then
        base := base || jsonb_build_object('catalogId', line ->> 'catalogId');
      end if;
      if coalesce(p_job ->> 'equipmentId', '') <> '' then
        base := base || jsonb_build_object('equipmentId', p_job ->> 'equipmentId');
      end if;

      if category = 'strut' then
        component := base || jsonb_build_object(
          'termMonths', 0, 'lifetime', false, 'expiresAt', 'null'::jsonb, 'coverage', 'none'
        );
      elsif category = 'opener' then
        component := base || jsonb_build_object(
          'termMonths', 'null'::jsonb, 'lifetime', false, 'expiresAt', 'null'::jsonb, 'coverage', 'manufacturer'
        );
      else
        term := public.warranty_resolve_term(p_org_id, line, category, terms, option_data ->> 'warranty');
        if term is null then
          component := base || jsonb_build_object(
            'termMonths', 0, 'lifetime', false, 'expiresAt', 'null'::jsonb, 'coverage', 'none',
            'notes', 'No warranty term stated — verify'
          );
        elsif term -> 'months' = 'null'::jsonb then
          component := base || jsonb_build_object(
            'termMonths', 'null'::jsonb, 'lifetime', true, 'expiresAt', 'null'::jsonb, 'coverage', 'covered'
          );
        elsif coalesce((term ->> 'months')::integer, 0) = 0 then
          component := base || jsonb_build_object(
            'termMonths', 0, 'lifetime', false, 'expiresAt', 'null'::jsonb, 'coverage', 'none'
          );
        else
          months := (term ->> 'months')::integer;
          component := base || jsonb_build_object(
            'termMonths', months,
            'lifetime', false,
            'expiresAt', to_jsonb(to_char(public.warranty_add_months(p_start, months), 'YYYY-MM-DD')),
            'coverage', 'covered'
          );
        end if;
      end if;

      found_idx := null;
      for i in 0 .. jsonb_array_length(components) - 1 loop
        if components -> i ->> 'key' = category then
          found_idx := i;
          exit;
        end if;
      end loop;
      if found_idx is null then
        components := components || jsonb_build_array(component);
      elsif public.warranty_component_strength(component) > public.warranty_component_strength(components -> found_idx) then
        components := jsonb_set(components, array[found_idx::text], component);
      end if;
    end loop;
  end loop;

  return jsonb_build_object(
    'components', components,
    'notes', nullif(array_to_string(notes, E'\n'), ''),
    'optionName', option_data ->> 'name'
  );
end
$$;

-- A tech insert may log a claim, including a visit link, and may not
-- record an outcome. Claims with no id are dropped (they would otherwise
-- be appended again on every upload).
create or replace function public.warranty_claims_for_tech_insert(p_claims jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  claim jsonb;
  result jsonb := '[]'::jsonb;
begin
  for claim in select entry.item_data
    from jsonb_array_elements(coalesce(p_claims, '[]'::jsonb)) as entry(item_data)
  loop
    if jsonb_typeof(claim) is distinct from 'object' then continue; end if;
    if coalesce(claim ->> 'id', '') = '' then continue; end if;
    result := result || jsonb_build_array(claim - 'resolution' - 'resolvedAt');
  end loop;
  return result;
end
$$;

-- The record a tech is allowed to create. Raises unless p_id is w_<jobId>
-- for a completed job in this company that the caller may write (same
-- assignee rule as tech_upsert_job). Terms, customer, void, transfer and
-- source come from that job — never from p_data. Claim outcomes are removed.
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
  if job is null
     or coalesce(job ->> 'assigneeId', '') not in ('', coalesce(auth.uid()::text, '')) then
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

-- True when the incoming claim is trying to set an outcome the stored
-- claim does not already have. A repeated outcome (the device downloaded
-- the office's decision and is uploading again) is not a change.
create or replace function public.warranty_claim_sets_outcome(p_stored jsonb, p_incoming jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select (
    coalesce(p_incoming ->> 'resolution', '') <> ''
    and p_incoming ->> 'resolution' is distinct from p_stored ->> 'resolution'
  ) or (
    coalesce(p_incoming ->> 'resolvedAt', '') <> ''
    and p_incoming ->> 'resolvedAt' is distinct from p_stored ->> 'resolvedAt'
  )
$$;

-- Existing-record merge. New claims are appended (outcomes refused).
-- A visit link is filled in when the stored claim has none, and a
-- different link is refused. An outcome the server does not already
-- have is refused — it is not dropped quietly. Id-less claims are skipped.
create or replace function public.merge_warranty_for_tech(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  claim jsonb;
  stored jsonb;
  merged jsonb := coalesce(old_data -> 'claims', '[]'::jsonb);
  result jsonb := old_data;
  i integer;
  n integer;
  found boolean;
begin
  for claim in select entry.item_data
    from jsonb_array_elements(coalesce(new_data -> 'claims', '[]'::jsonb)) as entry(item_data)
  loop
    if jsonb_typeof(claim) is distinct from 'object' then continue; end if;
    if coalesce(claim ->> 'id', '') = '' then continue; end if;
    found := false;
    n := jsonb_array_length(merged);
    for i in 0 .. n - 1 loop
      if merged -> i ->> 'id' = claim ->> 'id' then
        found := true;
        stored := merged -> i;
        if public.warranty_claim_sets_outcome(stored, claim) then
          raise exception 'tech cannot set a claim outcome' using errcode = '42501';
        end if;
        if coalesce(stored ->> 'visitJobId', '') = '' and coalesce(claim ->> 'visitJobId', '') <> '' then
          stored := jsonb_set(stored, '{visitJobId}', to_jsonb(claim ->> 'visitJobId'), true);
          merged := jsonb_set(merged, array[i::text], stored, true);
        elsif coalesce(stored ->> 'visitJobId', '') <> ''
              and coalesce(claim ->> 'visitJobId', '') <> ''
              and stored ->> 'visitJobId' is distinct from claim ->> 'visitJobId' then
          raise exception 'tech cannot change a claim visit' using errcode = '42501';
        end if;
        exit;
      end if;
    end loop;
    if not found then
      if public.warranty_claim_sets_outcome('{}'::jsonb, claim) then
        raise exception 'tech cannot set a claim outcome' using errcode = '42501';
      end if;
      merged := merged || jsonb_build_array(claim - 'resolution' - 'resolvedAt');
    end if;
  end loop;
  result := jsonb_set(result, '{claims}', merged, true);
  return result;
end
$$;

-- True when an update only marks components superseded (the insert path's
-- follow-up write) and changes nothing else.
create or replace function public.warranty_tech_update_is_supersede(old_data jsonb, new_data jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  old_c jsonb;
  new_c jsonb;
  i integer;
  n integer;
begin
  if (old_data - 'components') is distinct from (new_data - 'components') then
    return false;
  end if;
  n := jsonb_array_length(coalesce(old_data -> 'components', '[]'::jsonb));
  if n is distinct from jsonb_array_length(coalesce(new_data -> 'components', '[]'::jsonb)) then
    return false;
  end if;
  for i in 0 .. n - 1 loop
    old_c := old_data -> 'components' -> i;
    new_c := new_data -> 'components' -> i;
    if (old_c - 'supersededAt' - 'supersededByJobId')
       is distinct from (new_c - 'supersededAt' - 'supersededByJobId') then
      return false;
    end if;
    if coalesce(old_c ->> 'supersededAt', '') <> ''
       and old_c ->> 'supersededAt' is distinct from new_c ->> 'supersededAt' then
      return false;
    end if;
    if coalesce(old_c ->> 'supersededByJobId', '') <> ''
       and old_c ->> 'supersededByJobId' is distinct from new_c ->> 'supersededByJobId' then
      return false;
    end if;
  end loop;
  return true;
end
$$;

-- Supersede stays limited to the incoming record's own equipment. A
-- component that names some other door cannot replace that door's coverage.
create or replace function public.warranty_with_supersede(existing jsonb, incoming jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  component jsonb;
  next_components jsonb := '[]'::jsonb;
  changed boolean := false;
  start_date text := incoming ->> 'startDate';
  job_id text := incoming ->> 'jobId';
  equipment_id text := coalesce(incoming ->> 'equipmentId', '');
begin
  if coalesce(start_date, '') = '' or equipment_id = '' then
    return existing;
  end if;
  for component in select entry.item_data
    from jsonb_array_elements(coalesce(existing -> 'components', '[]'::jsonb)) as entry(item_data)
  loop
    if coalesce(component ->> 'supersededAt', '') = ''
       and coalesce(component ->> 'equipmentId', '') <> ''
       and exists (
         select 1
         from jsonb_array_elements(coalesce(incoming -> 'components', '[]'::jsonb)) incoming_component
         where incoming_component.value ->> 'category' = component ->> 'category'
           and incoming_component.value ->> 'equipmentId' = equipment_id
           and incoming_component.value ->> 'equipmentId' = component ->> 'equipmentId'
       )
    then
      component := jsonb_set(component, '{supersededAt}', to_jsonb(start_date), true);
      if coalesce(job_id, '') <> '' then
        component := jsonb_set(component, '{supersededByJobId}', to_jsonb(job_id), true);
      end if;
      changed := true;
    end if;
    next_components := next_components || jsonb_build_array(component);
  end loop;
  if not changed then
    return existing;
  end if;
  return jsonb_set(existing, '{components}', next_components, true);
end
$$;

-- Runs for every write, including the security-definer upsert (RLS does
-- not). Office writes pass through. A tech insert is replaced with the
-- job-derived record. A tech update may only be the claims merge or the
-- supersede follow-up.
create or replace function public.warranty_guard_tech_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  merged jsonb;
begin
  if public.my_role(new.org_id) is distinct from 'tech' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.data := public.warranty_record_for_tech_insert(new.org_id, new.id, new.data);
    return new;
  end if;
  if public.warranty_tech_update_is_supersede(old.data, new.data) then
    return new;
  end if;
  merged := public.merge_warranty_for_tech(old.data, new.data);
  if merged is distinct from new.data then
    raise exception 'tech cannot change warranty terms' using errcode = '42501';
  end if;
  return new;
end
$$;

drop trigger if exists warranty_guard_tech_write on public.warranties;
create trigger warranty_guard_tech_write
  before insert or update on public.warranties
  for each row execute function public.warranty_guard_tech_write();

-- Output columns stay `id` and `rev` (the sync client reads those names).
-- Every column in the body is qualified: those output names are PL/pgSQL
-- variables, and an unqualified `id` in the supersede subquery is the
-- ambiguous reference that rolled back every new tech record.
create or replace function public.tech_upsert_warranty(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
returns table (id text, rev bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select w.data, w.rev into old_data, old_rev
  from public.warranties w
  where w.org_id = p_org_id and w.id = p_id
  for update;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then
    return;
  end if;
  -- INSERT ... ON CONFLICT still fires BEFORE INSERT, which rebuilds the
  -- row from the job and then fails the update check. Insert only a
  -- brand-new record. An existing one is a plain update of the claims
  -- merge, and a merge that changes nothing is skipped so rev stays put.
  if old_data is null then
    clean := public.warranty_record_for_tech_insert(p_org_id, p_id, p_data);
    insert into public.warranties (org_id, id, data, deleted, created_by, updated_by)
      values (p_org_id, p_id, clean, false, auth.uid(), auth.uid());
  else
    clean := public.merge_warranty_for_tech(old_data, p_data);
    if clean is distinct from old_data then
      update public.warranties w
        set data = clean, updated_by = auth.uid()
        where w.org_id = p_org_id and w.id = p_id;
    end if;
  end if;
  -- Re-read what was stored (the guard trigger sanitizes a tech insert)
  -- and supersede only from that, only for a brand-new record.
  if old_data is null then
    select w.data into clean
    from public.warranties w
    where w.org_id = p_org_id and w.id = p_id;
    if coalesce(clean ->> 'equipmentId', '') <> '' then
      update public.warranties w
      set data = s.next_data
      from (
        select w2.id as row_id, public.warranty_with_supersede(w2.data, clean) as next_data
        from public.warranties w2
        where w2.org_id = p_org_id
          and w2.id <> p_id
          and w2.deleted = false
          and coalesce(w2.data ->> 'voidedAt', '') = ''
      ) s
      where w.org_id = p_org_id
        and w.id = s.row_id
        and s.next_data is distinct from w.data;
    end if;
  end if;
  return query
    select w.id, w.rev
    from public.warranties w
    where w.org_id = p_org_id and w.id = p_id;
end
$$;

-- Direct table writes stay office-only. These restrictive policies keep
-- that true even if a later permissive policy allows every member to
-- write: a tech's insert or update fails the check. The security-definer
-- function bypasses RLS, so the guard trigger above enforces the same
-- rule on that path.
drop policy if exists "techs cannot insert warranties directly" on public.warranties;
create policy "techs cannot insert warranties directly"
  on public.warranties
  as restrictive
  for insert
  to authenticated
  with check ((select public.my_role(org_id)) is distinct from 'tech');

drop policy if exists "techs cannot update warranties directly" on public.warranties;
create policy "techs cannot update warranties directly"
  on public.warranties
  as restrictive
  for update
  to authenticated
  using ((select public.my_role(org_id)) is distinct from 'tech')
  with check ((select public.my_role(org_id)) is distinct from 'tech');

revoke execute on function public.warranty_add_months(date, integer) from public, anon, authenticated;
revoke execute on function public.warranty_months_from_text(text) from public, anon, authenticated;
revoke execute on function public.warranty_line_categories(jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_resolve_term(uuid, jsonb, text, jsonb, text) from public, anon, authenticated;
revoke execute on function public.warranty_component_strength(jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_components_for_job(uuid, jsonb, date) from public, anon, authenticated;
revoke execute on function public.warranty_claims_for_tech_insert(jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_record_for_tech_insert(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_claim_sets_outcome(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_tech_update_is_supersede(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_guard_tech_write() from public, anon;
grant execute on function public.warranty_guard_tech_write() to authenticated;
revoke execute on function public.merge_warranty_for_tech(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.warranty_with_supersede(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) to authenticated;
