-- The job sanitizer parameter is named value; qualify the JSON array alias so
-- PL/pgSQL does not treat the SELECT target as ambiguous.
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
    items_result := items_result || jsonb_build_array((item - 'cost') || jsonb_build_object('price', 0));
  end loop;
  return jsonb_set(clean, '{items}', items_result);
end
$$;
