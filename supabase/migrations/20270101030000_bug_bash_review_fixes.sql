-- Review fixes for the bug-bash guards. Forward-only. Dev first. Not production.
--
-- 1. The warranty guard must run AFTER warranty_guard_tech_write. BEFORE
--    triggers fire alphabetically, and the tech trigger rebuilds the row
--    from the job. zz_guard_warranty_write checks the row that will be stored.
-- 2. Auto-registered components fall back to the category name when the
--    sold line has no name, and a negative term is recorded as no coverage.

drop trigger if exists guard_warranty_write on public.warranties;
drop trigger if exists zz_guard_warranty_write on public.warranties;

create or replace function public.guard_warranty_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  problem text;
begin
  if new.deleted then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.data -> 'startDate' is not distinct from old.data -> 'startDate'
     and new.data -> 'components' is not distinct from old.data -> 'components' then
    return new;
  end if;
  problem := public.warranty_record_problem(new.data);
  if problem is not null then
    raise exception '%', problem using errcode = '23514';
  end if;
  return new;
end
$$;

create trigger zz_guard_warranty_write
  before insert or update on public.warranties
  for each row execute function public.guard_warranty_write();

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
  line_label text;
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
      line_label := nullif(btrim(coalesce(line ->> 'name', '')), '');
      base := jsonb_build_object(
        'key', category,
        'category', category,
        'label', coalesce(line_label, initcap(category))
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
        elsif coalesce((term ->> 'months')::integer, 0) <= 0 then
          component := base || jsonb_build_object(
            'termMonths', 0, 'lifetime', false, 'expiresAt', 'null'::jsonb, 'coverage', 'none',
            'notes', case when coalesce((term ->> 'months')::integer, 0) < 0
              then 'No warranty term stated — verify' else null end
          );
          if component ->> 'notes' is null then
            component := component - 'notes';
          end if;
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

revoke execute on function public.warranty_components_for_job(uuid, jsonb, date) from public, anon, authenticated;
