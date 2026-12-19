-- Discounts follow the existing office-only price controls on tech sync.
create or replace function public.tech_mark(p_item jsonb, p_old jsonb, p_me text)
returns jsonb
language sql immutable
set search_path = public
as $$
  -- Keep only the saved discount, even for a newly uploaded tech quote.
  select (case
    when p_old is not null and p_old ? 'addedBy' then (p_item - 'addedBy') || jsonb_build_object('addedBy', p_old -> 'addedBy')
    when p_old is null and p_item ->> 'addedBy' = p_me then p_item
    else p_item - 'addedBy'
  end - 'discount') || case when p_old ? 'discount'
    then jsonb_build_object('discount', p_old -> 'discount') else '{}'::jsonb end
$$;

create or replace function public.merge_line_private(old_items jsonb, new_items jsonb, preserve_price boolean)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  item jsonb;
  old_item jsonb;
  result jsonb := '[]'::jsonb;
begin
  for item in select value from jsonb_array_elements(coalesce(new_items, '[]'::jsonb)) value loop
    item := item - 'cost';
    select value into old_item
      from jsonb_array_elements(coalesce(old_items, '[]'::jsonb)) value
      where value ->> 'id' = item ->> 'id' limit 1;
    if old_item ? 'cost' then item := item || jsonb_build_object('cost', old_item -> 'cost'); end if;
    if preserve_price then
      item := item - 'discount';
      if old_item ? 'discount' then item := item || jsonb_build_object('discount', old_item -> 'discount'); end if;
      item := item || jsonb_build_object('price', coalesce(old_item -> 'price', '0'::jsonb));
    end if;
    result := result || jsonb_build_array(item);
    old_item := null;
  end loop;
  return result;
end
$$;

create or replace function public.job_without_money(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  clean jsonb := public.without_costs(value) - 'invoiceId';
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
