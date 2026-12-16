-- Name check for databases that already have template_draft_line.
-- A line is rejected when its name or price is not the catalog item's own.
-- Prices stay the catalog jsonb number. Applied on dev only.

create or replace function public.template_draft_line(company uuid, line jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  item_id text;
  item_data jsonb;
  variant jsonb;
  have numeric;
  want numeric;
  qty integer;
  built jsonb;
  cname text;
begin
  if jsonb_typeof(line) is distinct from 'object'
     or coalesce(line->>'catalogId', '') = ''
     or coalesce(line->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$'
     or length(line->>'price') > 20 then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;
  have := (line->>'price')::numeric;

  select c.id, c.data into item_id, item_data
  from public.catalog_items c
  where c.org_id = company and c.id = line->>'catalogId' and not c.deleted;
  if item_id is null then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(line->>'variantId', '')), '') is not null then
    select v into variant
    from jsonb_array_elements(
      case when jsonb_typeof(item_data->'variants') = 'array' then item_data->'variants' else '[]'::jsonb end
    ) v
    where v->>'id' = line->>'variantId'
    limit 1;
    if variant is null or coalesce(variant->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
      raise exception 'A line does not match a price book item.' using errcode = '22023';
    end if;
    want := (variant->>'price')::numeric;
  else
    if coalesce(item_data->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
      raise exception 'A line does not match a price book item.' using errcode = '22023';
    end if;
    want := (item_data->>'price')::numeric;
  end if;
  if have is distinct from want then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if line ? 'qty' and coalesce(line->>'qty', '') !~ '^[0-9]+$' then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;
  qty := coalesce(nullif(line->>'qty', '')::integer, 1);
  if qty < 1 or qty > 99 then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if nullif(item_data->>'customerName', '') is not null then
    cname := item_data->>'customerName';
  elsif variant is not null then
    cname := coalesce(item_data->>'name', '') || ' - ' || coalesce(variant->>'name', '');
  else
    cname := item_data->>'name';
  end if;
  -- The submitted name has to be that catalog name. A different name is not
  -- rewritten into the right item; the save is rejected.
  if btrim(coalesce(line->>'name', '')) is distinct from btrim(coalesce(cname, '')) then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  built := jsonb_build_object(
    'id', case
      when coalesce(line->>'id', '') ~ '^[A-Za-z0-9-]{1,80}$' then line->>'id'
      else gen_random_uuid()::text
    end,
    'name', cname,
    'qty', qty,
    'catalogId', item_id
  );
  if variant is null then
    built := built || jsonb_build_object('price', item_data->'price');
  else
    built := built || jsonb_build_object('price', variant->'price', 'variantId', to_jsonb(variant->>'id'));
  end if;
  if variant is null and jsonb_typeof(item_data->'cost') = 'number' then
    built := built || jsonb_build_object('cost', item_data->'cost');
  elsif variant is not null and jsonb_typeof(variant->'cost') = 'number' then
    built := built || jsonb_build_object('cost', variant->'cost');
  end if;
  if nullif(item_data->>'description', '') is not null then
    built := built || jsonb_build_object('description', item_data->>'description');
  end if;
  if item_data ? 'warrantyMonths' then
    built := built || jsonb_build_object('warrantyMonths', item_data->'warrantyMonths');
  end if;
  return built;
end;
$$;
