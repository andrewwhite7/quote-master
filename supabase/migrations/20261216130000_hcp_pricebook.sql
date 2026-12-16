-- Housecall Pro price book import (issue #375, step 1).
--
-- Company comes from the owner's session, never from the client. The function
-- is security invoker, so catalog RLS still applies. Prices are integer cents
-- divided by 100 as numeric: nothing here rounds a price.
--
-- A match is the Housecall id (uuid), or the SKU when the row has no id.
-- A match updates name, description, and price only when they differ.
-- One batch id tags every row that batch writes. Undo reverses that batch.

alter table public.catalog_items
  add column hcp_batch_id uuid,
  add column hcp_inserted_batch uuid,
  add column hcp_external_id text,
  add column hcp_sku text,
  add column hcp_prior jsonb,
  add column hcp_batch_at timestamptz;

comment on column public.catalog_items.hcp_batch_id is
  'Latest Housecall price book batch that wrote this row. Outside the synced JSON.';
comment on column public.catalog_items.hcp_inserted_batch is
  'Batch that inserted this row. Stays put when a later batch only updates it.';
comment on column public.catalog_items.hcp_prior is
  'Snapshot from before the latest batch update, nested when several batches updated the row.';

create unique index catalog_items_hcp_external_id_key
  on public.catalog_items (org_id, hcp_external_id)
  where hcp_external_id is not null and not deleted;

create index catalog_items_hcp_sku_idx
  on public.catalog_items (org_id, lower(hcp_sku))
  where hcp_sku is not null and not deleted;

create index catalog_items_hcp_batch_idx
  on public.catalog_items (org_id, hcp_batch_id)
  where hcp_batch_id is not null;

-- True when the file row's name, description, and price already match the saved item.
create function public.hcp_pricebook_matches(item jsonb, data jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select nullif(btrim(item->>'name'), '') is not distinct from nullif(btrim(data->>'name'), '')
    and nullif(btrim(coalesce(item->>'description', '')), '')
      is not distinct from nullif(btrim(coalesce(data->>'description', '')), '')
    and case
      when coalesce(item->>'priceCents', '') ~ '^-?[0-9]+$' and length(item->>'priceCents') <= 15
        then (item->>'priceCents')::numeric / 100
      else null
    end is not distinct from case
      when coalesce(data->>'price', '') ~ '^-?[0-9]+(\.[0-9]+)?$'
        then (data->>'price')::numeric
      else null
    end
$$;

-- Null preview token is a dry run. Confirm repeats the plan under the same
-- company lock and rejects a stale token (including a company switch).
create function public.import_hcp_pricebook(records jsonb, preview_token text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid;
  batch uuid;
  row_item jsonb;
  id_key text;
  sku_key text;
  cents text;
  existing_id text;
  new_id text;
  planned jsonb;
  current_data jsonb;
  same boolean;
  added integer := 0;
  updated integer := 0;
  unchanged integer := 0;
  skipped integer := 0;
  wrote integer := 0;
  token text;
  plan_json jsonb;
  pos integer;
  uid text;
  item_name text;
  description text;
  category text;
  unit text;
  price numeric;
  taxable jsonb;
  payload jsonb;
  prior jsonb;
  rec record;
begin
  if jsonb_typeof(records) is distinct from 'array' then
    raise exception 'records must be an array';
  end if;
  if jsonb_array_length(records) > 5000 then
    raise exception 'Price book file is too large (5000 item limit).';
  end if;

  select m.org_id into company
  from public.members m
  where m.user_id = auth.uid() and m.active
  order by m.created_at
  limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can import a price book';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(company::text, 375));

  create temporary table hcp_pb_seen (
    kind text not null,
    k text not null,
    item_id text not null,
    primary key (kind, k)
  ) on commit drop;

  create temporary table hcp_pb_plan (
    item_id text primary key,
    is_new boolean not null,
    item jsonb not null,
    current_data jsonb
  ) on commit drop;

  insert into pg_temp.hcp_pb_seen (kind, k, item_id)
  select 'id', c.hcp_external_id, c.id
  from public.catalog_items c
  where c.org_id = company and not c.deleted and c.hcp_external_id is not null
  on conflict do nothing;

  insert into pg_temp.hcp_pb_seen (kind, k, item_id)
  select 'sku', lower(c.hcp_sku), c.id
  from public.catalog_items c
  where c.org_id = company and not c.deleted and c.hcp_sku is not null
  on conflict do nothing;

  for row_item in select value from jsonb_array_elements(records) loop
    if jsonb_typeof(row_item) is distinct from 'object' then
      skipped := skipped + 1;
      continue;
    end if;
    id_key := nullif(btrim(row_item->>'hcpId'), '');
    sku_key := nullif(lower(btrim(row_item->>'sku')), '');
    cents := btrim(coalesce(row_item->>'priceCents', ''));
    if nullif(btrim(row_item->>'name'), '') is null
       or cents !~ '^-?[0-9]+$'
       or length(cents) > 15
       or (id_key is null and sku_key is null) then
      skipped := skipped + 1;
      continue;
    end if;

    existing_id := null;
    if id_key is not null then
      select s.item_id into existing_id from pg_temp.hcp_pb_seen s where s.kind = 'id' and s.k = id_key;
    elsif sku_key is not null then
      select s.item_id into existing_id from pg_temp.hcp_pb_seen s where s.kind = 'sku' and s.k = sku_key;
    end if;

    if existing_id is not null then
      planned := null;
      select p.item into planned from pg_temp.hcp_pb_plan p where p.item_id = existing_id;
      if found then
        same := btrim(row_item->>'name') is not distinct from btrim(planned->>'name')
          and nullif(btrim(coalesce(row_item->>'description', '')), '')
            is not distinct from nullif(btrim(coalesce(planned->>'description', '')), '')
          and row_item->>'priceCents' is not distinct from planned->>'priceCents';
        if same then
          unchanged := unchanged + 1;
        else
          updated := updated + 1;
          update pg_temp.hcp_pb_plan p set item = row_item where p.item_id = existing_id;
        end if;
      else
        select c.data into current_data
        from public.catalog_items c
        where c.org_id = company and c.id = existing_id and not c.deleted;
        if public.hcp_pricebook_matches(row_item, current_data) then
          unchanged := unchanged + 1;
        else
          updated := updated + 1;
          insert into pg_temp.hcp_pb_plan (item_id, is_new, item, current_data)
          values (existing_id, false, row_item, current_data);
        end if;
      end if;
      if id_key is not null then
        insert into pg_temp.hcp_pb_seen values ('id', id_key, existing_id) on conflict do nothing;
      end if;
      if sku_key is not null then
        insert into pg_temp.hcp_pb_seen values ('sku', sku_key, existing_id) on conflict do nothing;
      end if;
    else
      new_id := 'new:' || (added + 1)::text;
      insert into pg_temp.hcp_pb_plan (item_id, is_new, item, current_data)
      values (new_id, true, row_item, null);
      added := added + 1;
      if id_key is not null then
        insert into pg_temp.hcp_pb_seen (kind, k, item_id) values ('id', id_key, new_id);
      end if;
      if sku_key is not null then
        insert into pg_temp.hcp_pb_seen (kind, k, item_id) values ('sku', sku_key, new_id) on conflict do nothing;
      end if;
    end if;
  end loop;

  select count(*) into wrote
  from pg_temp.hcp_pb_plan p
  where p.is_new or not public.hcp_pricebook_matches(p.item, p.current_data);

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', p.item_id, 'new', p.is_new, 'item', p.item, 'current', p.current_data
  ) order by p.item_id), '[]'::jsonb)
  into plan_json
  from pg_temp.hcp_pb_plan p;

  token := md5(company::text || '|' || records::text || '|' || plan_json::text
    || '|' || added::text || '|' || updated::text || '|' || unchanged::text
    || '|' || skipped::text || '|' || wrote::text);

  if preview_token is not null then
    if token is distinct from preview_token then
      raise exception 'Price book changed. Preview the file again.';
    end if;
    if wrote > 0 then
      batch := gen_random_uuid();
      select coalesce(max(c.position), 0) + 1 into pos
      from public.catalog_items c where c.org_id = company;

      for rec in
        select p.item_id, p.is_new, p.item, p.current_data
        from pg_temp.hcp_pb_plan p
        where p.is_new or not public.hcp_pricebook_matches(p.item, p.current_data)
        order by p.is_new desc, p.item_id
      loop
        item_name := btrim(rec.item->>'name');
        description := btrim(coalesce(rec.item->>'description', ''));
        price := (rec.item->>'priceCents')::numeric / 100;
        if rec.is_new then
          uid := gen_random_uuid()::text;
          category := coalesce(nullif(btrim(coalesce(rec.item->>'category', '')), ''), 'Services');
          unit := btrim(coalesce(rec.item->>'unit', ''));
          taxable := case
            when jsonb_typeof(rec.item->'taxable') = 'boolean' then rec.item->'taxable'
            else 'false'::jsonb
          end;
          payload := jsonb_build_object(
            'id', uid, 'category', category, 'name', item_name, 'price', to_jsonb(price), 'taxable', taxable
          );
          if description <> '' then
            payload := payload || jsonb_build_object('description', description);
          end if;
          if unit <> '' then
            payload := payload || jsonb_build_object('unit', unit);
          end if;
          if coalesce(rec.item->>'costCents', '') ~ '^-?[0-9]+$' and length(rec.item->>'costCents') <= 15 then
            payload := payload || jsonb_build_object('cost', to_jsonb((rec.item->>'costCents')::numeric / 100));
          end if;
          insert into public.catalog_items (
            org_id, id, data, position, hcp_batch_id, hcp_inserted_batch,
            hcp_external_id, hcp_sku, hcp_batch_at
          ) values (
            company, uid, payload, pos, batch, batch,
            nullif(btrim(rec.item->>'hcpId'), ''),
            nullif(btrim(rec.item->>'sku'), ''),
            now()
          );
          pos := pos + 1;
        else
          payload := rec.current_data;
          payload := jsonb_set(payload, '{name}', to_jsonb(item_name));
          payload := jsonb_set(payload, '{price}', to_jsonb(price));
          if description <> '' then
            payload := jsonb_set(payload, '{description}', to_jsonb(description));
          else
            payload := payload - 'description';
          end if;
          prior := jsonb_build_object(
            'data', rec.current_data,
            'batch_id', (select c.hcp_batch_id from public.catalog_items c where c.org_id = company and c.id = rec.item_id),
            'external_id', (select c.hcp_external_id from public.catalog_items c where c.org_id = company and c.id = rec.item_id),
            'sku', (select c.hcp_sku from public.catalog_items c where c.org_id = company and c.id = rec.item_id)
          );
          if (select c.hcp_prior from public.catalog_items c where c.org_id = company and c.id = rec.item_id) is not null then
            prior := prior || jsonb_build_object('prior', (
              select c.hcp_prior from public.catalog_items c where c.org_id = company and c.id = rec.item_id
            ));
          end if;
          update public.catalog_items c
          set data = payload,
              hcp_prior = prior,
              hcp_batch_id = batch,
              hcp_batch_at = now(),
              updated_at = now()
          where c.org_id = company and c.id = rec.item_id and not c.deleted
            and c.data = rec.current_data;
          if not found then
            raise exception 'Price book changed. Preview the file again.';
          end if;
        end if;
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'added', added, 'updated', updated, 'unchanged', unchanged, 'skipped', skipped,
    'wrote', wrote, 'token', token, 'batch', batch
  );
end
$$;

-- Soft-deletes rows this batch inserted, and restores name, description, and
-- price on rows it updated, when nobody has edited them since.
create function public.undo_hcp_pricebook(batch uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid;
  restored integer := 0;
  removed integer := 0;
begin
  if batch is null then
    raise exception 'batch is required';
  end if;
  select m.org_id into company
  from public.members m
  where m.user_id = auth.uid() and m.active
  order by m.created_at
  limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can undo a price book import';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(company::text, 375));

  update public.catalog_items c
  set data = c.hcp_prior -> 'data',
      hcp_batch_id = nullif(c.hcp_prior ->> 'batch_id', '')::uuid,
      hcp_external_id = c.hcp_prior ->> 'external_id',
      hcp_sku = c.hcp_prior ->> 'sku',
      hcp_prior = c.hcp_prior -> 'prior',
      hcp_batch_at = now(),
      updated_at = now()
  where c.org_id = company
    and c.hcp_batch_id = batch
    and c.hcp_prior is not null
    and c.updated_at = c.hcp_batch_at
    and not c.deleted;
  get diagnostics restored = row_count;

  update public.catalog_items c
  set deleted = true,
      updated_at = now()
  where c.org_id = company
    and c.hcp_inserted_batch = batch
    and c.hcp_prior is null
    and c.updated_at = c.hcp_batch_at
    and not c.deleted;
  get diagnostics removed = row_count;

  return jsonb_build_object('restored', restored, 'removed', removed);
end
$$;

revoke all on function public.hcp_pricebook_matches(jsonb, jsonb) from public, anon;
revoke all on function public.import_hcp_pricebook(jsonb, text) from public, anon;
revoke all on function public.undo_hcp_pricebook(uuid) from public, anon;
grant execute on function public.hcp_pricebook_matches(jsonb, jsonb) to authenticated;
grant execute on function public.import_hcp_pricebook(jsonb, text) to authenticated;
grant execute on function public.undo_hcp_pricebook(uuid) to authenticated;
