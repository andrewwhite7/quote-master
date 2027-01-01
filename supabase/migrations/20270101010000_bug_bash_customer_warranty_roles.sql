-- Bug bash #617–#620. Forward-only. Apply on the dev project first.
-- Do not apply this to production from a coding session.
--
-- 1. Option warranty terms beat a pricebook term copied onto the quote line.
-- 2. A saved customer needs a name, a phone, or an email.
-- 3. Only owners and admins may soft-delete or restore a customer.
-- 4. Warranty edits reject a blank part, a blank/invalid start date, and a
--    zero or negative term.

-- ------------------------------------------------------------------ #617
-- Same body as 20261210120000, except the option's structured terms are
-- read before the line's copied warrantyMonths.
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

  if p_line ? 'warrantyMonths' then
    if jsonb_typeof(p_line -> 'warrantyMonths') = 'null' then
      return '{"months":null}'::jsonb;
    elsif jsonb_typeof(p_line -> 'warrantyMonths') = 'number' then
      return jsonb_build_object('months', round((p_line ->> 'warrantyMonths')::numeric)::integer);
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

revoke execute on function public.warranty_resolve_term(uuid, jsonb, text, jsonb, text) from public, anon, authenticated;

-- ------------------------------------------------------------------ #618
create or replace function public.customer_identity_ok(p_data jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(nullif(btrim(p_data ->> 'name'), ''), '') <> ''
      or coalesce(nullif(btrim(p_data ->> 'phone'), ''), '') <> ''
      or coalesce(nullif(btrim(p_data ->> 'email'), ''), '') <> '';
$$;

create or replace function public.guard_customer_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.deleted is distinct from old.deleted then
    if public.my_role(new.org_id) is distinct from 'owner'
       and public.my_role(new.org_id) is distinct from 'admin' then
      raise exception 'Only an owner or admin can delete or restore a customer.'
        using errcode = '42501';
    end if;
  end if;
  -- Soft-delete keeps the stored identity. Live writes need a name, phone, or email.
  if not new.deleted and not public.customer_identity_ok(new.data) then
    raise exception 'Add a name, phone, or email.'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists guard_customer_write on public.customers;
create trigger guard_customer_write
  before insert or update on public.customers
  for each row execute function public.guard_customer_write();

-- ------------------------------------------------------------------ #619
create or replace function public.warranty_record_problem(p_data jsonb)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  start_text text;
  start_day date;
  component jsonb;
  months numeric;
  coverage text;
begin
  start_text := btrim(coalesce(p_data ->> 'startDate', ''));
  if start_text = '' then
    return 'Add the start date.';
  end if;
  if start_text !~ '^\d{4}-\d{2}-\d{2}$' then
    return 'Enter a start date like 2026-12-31.';
  end if;
  begin
    start_day := start_text::date;
  exception when others then
    return 'Enter a real start date.';
  end;
  if start_day < date '1990-01-01' then
    return 'Enter a start date after 1990.';
  end if;
  if jsonb_typeof(p_data -> 'components') is distinct from 'array'
     or jsonb_array_length(p_data -> 'components') = 0 then
    return 'Add at least one part.';
  end if;
  for component in select value from jsonb_array_elements(p_data -> 'components')
  loop
    if btrim(coalesce(component ->> 'label', '')) = '' then
      return 'Every part needs a name.';
    end if;
    coverage := coalesce(component ->> 'coverage', 'covered');
    if coverage in ('none', 'manufacturer') then
      continue;
    end if;
    if coalesce((component ->> 'lifetime')::boolean, false)
       or component -> 'termMonths' = 'null'::jsonb then
      continue;
    end if;
    begin
      months := (component ->> 'termMonths')::numeric;
    exception when others then
      return 'Term must be a positive whole number of months, or Lifetime.';
    end;
    if months is null or months <= 0 or months <> trunc(months) then
      return 'Term must be a positive whole number of months, or Lifetime.';
    end if;
  end loop;
  return null;
end
$$;

create or replace function public.guard_warranty_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  problem text;
begin
  -- Claim-only tech updates keep the stored terms. Re-check when the
  -- start date or the parts change, and on every insert.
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

drop trigger if exists guard_warranty_write on public.warranties;
create trigger guard_warranty_write
  before insert or update on public.warranties
  for each row execute function public.guard_warranty_write();
