-- Andrew, Dec 3: techs build scope up from the pricebook at set prices and
-- never reduce a total. Reductions go through the office.
--
-- On top of 20261207120000 (prices kept, whole quantities), a tech upload:
--   - can't remove an option, line or extra the office put on the quote
--     (it is put back);
--   - can't lower the quantity of an office line;
--   - may change or remove what that tech added (addedBy = their user id).
-- addedBy is kept from the saved copy for existing things, and accepted on
-- new things only when it names the uploading tech.

create or replace function public.tech_mark(p_item jsonb, p_old jsonb, p_me text)
returns jsonb
language sql immutable
set search_path = public
as $$
  select case
    when p_old is not null and p_old ? 'addedBy' then (p_item - 'addedBy') || jsonb_build_object('addedBy', p_old -> 'addedBy')
    when p_old is null and p_item ->> 'addedBy' = p_me then p_item
    else p_item - 'addedBy'
  end
$$;

create or replace function public.tech_lock_prices(p_org_id uuid, old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  me text := coalesce(auth.uid()::text, '');
  old_prices jsonb := '{}'::jsonb;
  old_lines jsonb := '{}'::jsonb;
  old_option jsonb;
  option_data jsonb;
  item jsonb;
  old_item jsonb;
  items_result jsonb;
  options_result jsonb := '[]'::jsonb;
  addons_result jsonb := '[]'::jsonb;
  kept_ids text[];
  qty numeric;
  result jsonb := new_data;
begin
  select coalesce(jsonb_object_agg(line ->> 'id', line), '{}'::jsonb) into old_lines
  from (
    select i as line from jsonb_array_elements(coalesce(old_data -> 'options', '[]'::jsonb)) o,
      jsonb_array_elements(coalesce(o -> 'items', '[]'::jsonb)) i
    union all
    select a from jsonb_array_elements(coalesce(old_data -> 'addOns', '[]'::jsonb)) a
  ) lines
  where coalesce(line ->> 'id', '') <> '';
  select coalesce(jsonb_object_agg(k, v -> 'price'), '{}'::jsonb) into old_prices from jsonb_each(old_lines) as e(k, v);

  for option_data in select value from jsonb_array_elements(coalesce(new_data -> 'options', '[]'::jsonb)) value loop
    select o into old_option from jsonb_array_elements(coalesce(old_data -> 'options', '[]'::jsonb)) o
      where o ->> 'id' = option_data ->> 'id' limit 1;
    items_result := '[]'::jsonb;
    kept_ids := '{}';
    for item in select value from jsonb_array_elements(coalesce(option_data -> 'items', '[]'::jsonb)) value loop
      old_item := old_lines -> (item ->> 'id');
      qty := greatest(1, ceil(coalesce(public.json_num(item -> 'qty'), 1)));
      if old_item is not null and coalesce(old_item ->> 'addedBy', '') <> me then
        qty := greatest(qty, coalesce(public.json_num(old_item -> 'qty'), 1));
      end if;
      item := public.tech_mark(item, old_item, me);
      item := item || jsonb_build_object('qty', qty, 'price', public.tech_line_price(p_org_id, old_prices, item));
      items_result := items_result || jsonb_build_array(item);
      kept_ids := kept_ids || (item ->> 'id');
    end loop;
    -- Office lines removed from this option come back.
    if old_option is not null then
      for old_item in select value from jsonb_array_elements(coalesce(old_option -> 'items', '[]'::jsonb)) value loop
        if not (old_item ->> 'id' = any(kept_ids)) and coalesce(old_item ->> 'addedBy', '') <> me then
          items_result := items_result || jsonb_build_array(old_item);
        end if;
      end loop;
    end if;
    option_data := public.tech_mark(jsonb_set(option_data, '{items}', items_result), old_option, me);
    options_result := options_result || jsonb_build_array(option_data);
    old_option := null;
  end loop;
  -- Office options removed from the quote come back, as they were saved.
  for old_option in select value from jsonb_array_elements(coalesce(old_data -> 'options', '[]'::jsonb)) value loop
    if coalesce(old_option ->> 'addedBy', '') <> me
       and not exists (select 1 from jsonb_array_elements(options_result) n where n ->> 'id' = old_option ->> 'id') then
      options_result := options_result || jsonb_build_array(old_option);
    end if;
  end loop;

  kept_ids := '{}';
  for item in select value from jsonb_array_elements(coalesce(new_data -> 'addOns', '[]'::jsonb)) value loop
    old_item := old_lines -> (item ->> 'id');
    item := public.tech_mark(item, old_item, me);
    addons_result := addons_result || jsonb_build_array(item || jsonb_build_object('price', public.tech_line_price(p_org_id, old_prices, item)));
    kept_ids := kept_ids || (item ->> 'id');
  end loop;
  for old_item in select value from jsonb_array_elements(coalesce(old_data -> 'addOns', '[]'::jsonb)) value loop
    if not (old_item ->> 'id' = any(kept_ids)) and coalesce(old_item ->> 'addedBy', '') <> me then
      addons_result := addons_result || jsonb_build_array(old_item);
    end if;
  end loop;

  if result ? 'options' or old_data ? 'options' then result := jsonb_set(result, '{options}', options_result); end if;
  if result ? 'addOns' or old_data ? 'addOns' then result := jsonb_set(result, '{addOns}', addons_result); end if;
  return result;
end
$$;

revoke execute on function public.tech_mark(jsonb, jsonb, text) from public, anon, authenticated;
revoke execute on function public.tech_lock_prices(uuid, jsonb, jsonb) from public, anon, authenticated;
