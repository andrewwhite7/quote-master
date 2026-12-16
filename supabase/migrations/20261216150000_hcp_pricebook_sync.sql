-- The confirm result names every row this batch wrote, so the device can
-- adopt those prices before it syncs. Otherwise a later upload of the
-- pre-import copy puts the old price back and leaves the batch stamp behind.
-- Recent batches are listed for the signed-in owner so Undo works after
-- leaving the result screen.

create or replace function public.import_hcp_pricebook(records jsonb, preview_token text default null)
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
  have_id text;
  needs_id boolean;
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
  applied jsonb := '[]'::jsonb;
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
    current_data jsonb,
    fill_id boolean not null default false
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
    have_id := null;
    if id_key is not null then
      select s.item_id into existing_id from pg_temp.hcp_pb_seen s where s.kind = 'id' and s.k = id_key;
    end if;
    -- Id misses fall back to SKU, unless that SKU already belongs to a different Housecall id.
    if existing_id is null and sku_key is not null then
      select s.item_id into existing_id from pg_temp.hcp_pb_seen s where s.kind = 'sku' and s.k = sku_key;
      if existing_id is not null and id_key is not null then
        if existing_id like 'new:%' then
          select nullif(btrim(p.item->>'hcpId'), '') into have_id
          from pg_temp.hcp_pb_plan p where p.item_id = existing_id;
        else
          select c.hcp_external_id into have_id
          from public.catalog_items c
          where c.org_id = company and c.id = existing_id and not c.deleted;
        end if;
        if have_id is not null and have_id is distinct from id_key then
          existing_id := null;
          have_id := null;
        end if;
      end if;
    end if;

    if existing_id is not null then
      if existing_id not like 'new:%' and have_id is null and id_key is not null then
        select c.hcp_external_id into have_id
        from public.catalog_items c
        where c.org_id = company and c.id = existing_id and not c.deleted;
      end if;
      needs_id := id_key is not null and have_id is null and existing_id not like 'new:%';
      planned := null;
      select p.item into planned from pg_temp.hcp_pb_plan p where p.item_id = existing_id;
      if found then
        same := btrim(row_item->>'name') is not distinct from btrim(planned->>'name')
          and nullif(btrim(coalesce(row_item->>'description', '')), '')
            is not distinct from nullif(btrim(coalesce(planned->>'description', '')), '')
          and row_item->>'priceCents' is not distinct from planned->>'priceCents'
          and (id_key is null or nullif(btrim(planned->>'hcpId'), '') is not distinct from id_key);
        if same then
          unchanged := unchanged + 1;
        else
          updated := updated + 1;
          update pg_temp.hcp_pb_plan p
          set item = row_item, fill_id = p.fill_id or needs_id
          where p.item_id = existing_id;
        end if;
      else
        select c.data into current_data
        from public.catalog_items c
        where c.org_id = company and c.id = existing_id and not c.deleted;
        if public.hcp_pricebook_matches(row_item, current_data) and not needs_id then
          unchanged := unchanged + 1;
        else
          updated := updated + 1;
          insert into pg_temp.hcp_pb_plan (item_id, is_new, item, current_data, fill_id)
          values (existing_id, false, row_item, current_data, needs_id);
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
      insert into pg_temp.hcp_pb_plan (item_id, is_new, item, current_data, fill_id)
      values (new_id, true, row_item, null, false);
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
  where p.is_new or p.fill_id or not public.hcp_pricebook_matches(p.item, p.current_data);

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
        where p.is_new or p.fill_id or not public.hcp_pricebook_matches(p.item, p.current_data)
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
          applied := applied || jsonb_build_array(jsonb_build_object(
            'id', uid, 'name', item_name, 'description', nullif(description, ''),
            'priceCents', (rec.item->>'priceCents')::bigint, 'deleted', false
          ));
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
              hcp_external_id = coalesce(c.hcp_external_id, nullif(btrim(rec.item->>'hcpId'), '')),
              hcp_batch_id = batch,
              hcp_batch_at = now(),
              updated_at = now()
          where c.org_id = company and c.id = rec.item_id and not c.deleted
            and c.data = rec.current_data;
          if not found then
            raise exception 'Price book changed. Preview the file again.';
          end if;
          applied := applied || jsonb_build_array(jsonb_build_object(
            'id', rec.item_id, 'name', item_name, 'description', nullif(description, ''),
            'priceCents', (rec.item->>'priceCents')::bigint, 'deleted', false
          ));
        end if;
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'added', added, 'updated', updated, 'unchanged', unchanged, 'skipped', skipped,
    'wrote', wrote, 'token', token, 'batch', batch, 'applied', applied
  );
end
$$;

revoke all on function public.import_hcp_pricebook(jsonb, text) from public, anon;
grant execute on function public.import_hcp_pricebook(jsonb, text) to authenticated;

-- Same company-from-session rule as the import. Returns the rows Undo changed
-- so the device can adopt them instead of uploading the copy it had open.
create or replace function public.undo_hcp_pricebook(batch uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid;
  restored integer := 0;
  removed integer := 0;
  applied jsonb := '[]'::jsonb;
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

  with upd as (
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
      and not c.deleted
    returning c.id, c.data
  )
  select count(*)::int,
         coalesce(jsonb_agg(jsonb_build_object(
           'id', upd.id,
           'name', upd.data ->> 'name',
           'description', upd.data ->> 'description',
           'priceCents', ((upd.data ->> 'price')::numeric * 100)::bigint,
           'deleted', false
         )), '[]'::jsonb)
  into restored, applied
  from upd;

  with del as (
    update public.catalog_items c
    set deleted = true,
        updated_at = now()
    where c.org_id = company
      and c.hcp_inserted_batch = batch
      and c.hcp_prior is null
      and c.updated_at = c.hcp_batch_at
      and not c.deleted
    returning c.id
  )
  select count(*)::int,
         applied || coalesce(jsonb_agg(jsonb_build_object('id', del.id, 'deleted', true)), '[]'::jsonb)
  into removed, applied
  from del;

  return jsonb_build_object('restored', coalesce(restored, 0), 'removed', coalesce(removed, 0), 'applied', coalesce(applied, '[]'::jsonb));
end
$$;

-- Batches still on this company's price book, newest first. No company id argument.
create function public.list_hcp_pricebook_batches()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'batch', batch, 'at', at, 'items', items
  ) order by at desc), '[]'::jsonb)
  from (
    select c.hcp_batch_id as batch, max(c.hcp_batch_at) as at, count(*)::int as items
    from public.catalog_items c
    where c.hcp_batch_id is not null
      and not c.deleted
      and c.org_id = (
        select m.org_id from public.members m
        where m.user_id = auth.uid() and m.active
        order by m.created_at
        limit 1
      )
      and public.my_role(c.org_id) = 'owner'
    group by c.hcp_batch_id
    order by max(c.hcp_batch_at) desc
    limit 8
  ) recent
$$;

revoke all on function public.undo_hcp_pricebook(uuid) from public, anon;
revoke all on function public.list_hcp_pricebook_batches() from public, anon;
grant execute on function public.undo_hcp_pricebook(uuid) to authenticated;
grant execute on function public.list_hcp_pricebook_batches() to authenticated;
