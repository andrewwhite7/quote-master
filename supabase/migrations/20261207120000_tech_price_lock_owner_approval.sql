-- Dec 3 retest decisions.
--
-- 1. Techs build quotes from the pricebook at its prices. Freeform prices and
--    discounts are owner/admin-only. The app hides price editing from techs;
--    this enforces it for anything a tech's device uploads:
--      - a line that is already on the saved quote keeps its saved price;
--      - a new line must carry an office-set price: its pricebook price, or
--        the same name at the same price on a template or a saved quote
--        (covers starting from a template, duplicating an option or quote);
--      - otherwise it falls back to the pricebook/template price for that
--        item, or the upload is refused;
--      - quantities are whole numbers, at least 1 (a 0.5 quantity is a discount).
-- 2. Owner/admin "mark approved" is a real approval (via 'owner'): the job
--    trigger creates the job. Techs can't mark approved; an approval from a
--    tech's device must be a signature taken in person (via 'device').
-- 3. An approval is permanent once saved: a later upload can't replace it
--    (the first approval, signed or marked, wins).

create or replace function public.json_num(value jsonb)
returns numeric
language sql immutable
set search_path = public
as $$
  select case when jsonb_typeof(value) = 'number' then (value #>> '{}')::numeric end
$$;

-- The office-set price for a line a tech added, or null if there is none.
-- p_strict = false: no exact match, so return the price it should have.
create or replace function public.office_price(p_org_id uuid, p_item jsonb, p_strict boolean)
returns numeric
language plpgsql stable security definer
set search_path = public
as $$
declare
  given numeric := coalesce(public.json_num(p_item -> 'price'), 0);
  item_name text := coalesce(p_item ->> 'name', '');
  cat jsonb;
  variant jsonb;
  cat_price numeric;
  tpl_price numeric;
begin
  -- A $0 line can't lower a total.
  if given = 0 then return 0; end if;
  if coalesce(p_item ->> 'catalogId', '') <> '' then
    select c.data into cat from public.catalog_items c
      where c.org_id = p_org_id and c.id = p_item ->> 'catalogId' and not c.deleted;
    if cat is not null then
      if coalesce(p_item ->> 'variantId', '') <> '' then
        select v into variant from jsonb_array_elements(coalesce(cat -> 'variants', '[]'::jsonb)) v
          where v ->> 'id' = p_item ->> 'variantId' limit 1;
      end if;
      cat_price := public.json_num(coalesce(variant, cat) -> 'price');
      if cat_price = given then return given; end if;
    end if;
  end if;
  if exists (
    select 1 from public.templates t,
      jsonb_array_elements(coalesce(t.data -> 'options', '[]'::jsonb)) o,
      jsonb_array_elements(coalesce(o -> 'items', '[]'::jsonb)) i
    where t.org_id = p_org_id and not t.deleted
      and i ->> 'name' = item_name and public.json_num(i -> 'price') = given
  ) then return given; end if;
  if exists (
    select 1 from public.quotes q,
      jsonb_array_elements(coalesce(q.data -> 'options', '[]'::jsonb)) o,
      jsonb_array_elements(coalesce(o -> 'items', '[]'::jsonb)) i
    where q.org_id = p_org_id
      and i ->> 'name' = item_name and public.json_num(i -> 'price') = given
  ) or exists (
    select 1 from public.quotes q,
      jsonb_array_elements(coalesce(q.data -> 'addOns', '[]'::jsonb)) a
    where q.org_id = p_org_id
      and a ->> 'name' = item_name and public.json_num(a -> 'price') = given
  ) then return given; end if;
  if p_strict then return null; end if;
  if cat_price is not null then return cat_price; end if;
  select public.json_num(i -> 'price') into tpl_price from public.templates t,
      jsonb_array_elements(coalesce(t.data -> 'options', '[]'::jsonb)) o,
      jsonb_array_elements(coalesce(o -> 'items', '[]'::jsonb)) i
    where t.org_id = p_org_id and not t.deleted and i ->> 'name' = item_name
      and public.json_num(i -> 'price') is not null
    limit 1;
  return tpl_price;
end
$$;

create or replace function public.tech_line_price(p_org_id uuid, old_prices jsonb, p_item jsonb)
returns numeric
language plpgsql stable security definer
set search_path = public
as $$
declare
  price numeric;
begin
  if old_prices ? (p_item ->> 'id') then
    return coalesce(public.json_num(old_prices -> (p_item ->> 'id')), 0);
  end if;
  price := coalesce(public.office_price(p_org_id, p_item, true), public.office_price(p_org_id, p_item, false));
  if price is null then
    raise exception 'Only owners and admins can set prices' using errcode = '42501';
  end if;
  return price;
end
$$;

create or replace function public.tech_lock_prices(p_org_id uuid, old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  old_prices jsonb := '{}'::jsonb;
  option_data jsonb;
  item jsonb;
  items_result jsonb;
  options_result jsonb := '[]'::jsonb;
  addons_result jsonb := '[]'::jsonb;
  qty numeric;
  result jsonb := new_data;
begin
  select coalesce(jsonb_object_agg(line ->> 'id', line -> 'price'), '{}'::jsonb) into old_prices
  from (
    select i as line from jsonb_array_elements(coalesce(old_data -> 'options', '[]'::jsonb)) o,
      jsonb_array_elements(coalesce(o -> 'items', '[]'::jsonb)) i
    union all
    select a from jsonb_array_elements(coalesce(old_data -> 'addOns', '[]'::jsonb)) a
  ) lines
  where coalesce(line ->> 'id', '') <> '';

  for option_data in select value from jsonb_array_elements(coalesce(new_data -> 'options', '[]'::jsonb)) value loop
    items_result := '[]'::jsonb;
    for item in select value from jsonb_array_elements(coalesce(option_data -> 'items', '[]'::jsonb)) value loop
      qty := greatest(1, ceil(coalesce(public.json_num(item -> 'qty'), 1)));
      item := item || jsonb_build_object('qty', qty, 'price', public.tech_line_price(p_org_id, old_prices, item));
      items_result := items_result || jsonb_build_array(item);
    end loop;
    options_result := options_result || jsonb_build_array(jsonb_set(option_data, '{items}', items_result));
  end loop;
  for item in select value from jsonb_array_elements(coalesce(new_data -> 'addOns', '[]'::jsonb)) value loop
    addons_result := addons_result || jsonb_build_array(item || jsonb_build_object('price', public.tech_line_price(p_org_id, old_prices, item)));
  end loop;
  if result ? 'options' then result := jsonb_set(result, '{options}', options_result); end if;
  if result ? 'addOns' then result := jsonb_set(result, '{addOns}', addons_result); end if;
  return result;
end
$$;

-- Techs approve only by taking the customer's signature in person.
create or replace function public.tech_approval_rules(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb := new_data;
  a jsonb := new_data -> 'approval';
begin
  if jsonb_typeof(old_data -> 'approval') = 'object' then return result; end if; -- kept by keep_approval
  if jsonb_typeof(a) = 'object'
     and not (a ->> 'via' = 'device' and coalesce(a ->> 'signature', '') <> '') then
    result := result - 'approval';
  end if;
  if coalesce(jsonb_typeof(result -> 'approval'), 'null') <> 'object'
     and result ->> 'status' = 'approved'
     and coalesce(old_data ->> 'status', '') <> 'approved' then
    result := jsonb_set(result, '{status}', to_jsonb(coalesce(nullif(old_data ->> 'status', 'approved'), 'draft')));
  end if;
  return result;
end
$$;

create or replace function public.tech_upsert_quote(p_org_id uuid, p_id text, p_number integer, p_data jsonb)
returns table (id text, number integer, data jsonb)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  clean jsonb;
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  select q.data into old_data from public.quotes q where q.org_id = p_org_id and q.id = p_id for update;
  clean := case when old_data is null then public.without_costs(p_data) else public.merge_quote_private(old_data, p_data) end;
  clean := public.tech_lock_prices(p_org_id, coalesce(old_data, '{}'::jsonb), clean);
  clean := public.tech_approval_rules(coalesce(old_data, '{}'::jsonb), clean);
  insert into public.quotes (org_id, id, number, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, p_number, clean, false, auth.uid(), auth.uid())
  on conflict on constraint quotes_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select q.id, q.number, public.without_costs(q.data) from public.quotes q where q.org_id = p_org_id and q.id = p_id;
end
$$;

create or replace function public.keep_approval()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- First approval wins: once saved, no upload can drop or replace it.
  if jsonb_typeof(old.data -> 'approval') = 'object' then
    new.data := jsonb_set(new.data, '{approval}', old.data -> 'approval');
  end if;
  -- Approved always wins over any stale or manually selected status.
  if jsonb_typeof(new.data -> 'approval') = 'object' then
    new.data := jsonb_set(new.data, '{status}', '"approved"');
    new.data := new.data - 'declinedAt';
  end if;
  return new;
end
$$;

revoke execute on function public.json_num(jsonb) from public, anon, authenticated;
revoke execute on function public.office_price(uuid, jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.tech_line_price(uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.tech_lock_prices(uuid, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.tech_approval_rules(jsonb, jsonb) from public, anon, authenticated;
