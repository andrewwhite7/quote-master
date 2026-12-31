-- Review follow-up for Housecall Pro customer import.
-- Auto-skip only on HCP ID, email, or primary phone. Home, work, and extra
-- phone matches are possible duplicates and still import.
-- Undo targets the newest customers import log row and refuses a second undo.
-- Dev first. Never run against production without Andrew's go-ahead.

create or replace function public.hcp_customer_auto_keys(c jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct k), '{}')
  from (
    select 'id:' || nullif(trim(c->>'externalId'), '') as k
    union all
    select 'email:' || nullif(lower(trim(c->>'email')), '')
    union all
    select 'email:' || nullif(lower(trim(e)), '')
      from jsonb_array_elements_text(
        case when jsonb_typeof(c->'emails') = 'array' then c->'emails' else '[]'::jsonb end
      ) e
    union all
    select 'phone:' || public.hcp_phone_key(c->>'phone')
  ) keys
  where k is not null and k not in ('id:', 'email:', 'phone:')
$$;

-- Every stored phone, including home, work, and extras. Used to spot a
-- possible duplicate. These keys do not skip a customer import.
create or replace function public.hcp_customer_phone_keys(c jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct k), '{}')
  from (
    select 'phone:' || public.hcp_phone_key(c->>'phone') as k
    union all
    select 'phone:' || public.hcp_phone_key(c->>'homePhone')
    union all
    select 'phone:' || public.hcp_phone_key(c->>'workPhone')
    union all
    select 'phone:' || public.hcp_phone_key(p->>'value')
      from jsonb_array_elements(
        case when jsonb_typeof(c->'phones') = 'array' then c->'phones' else '[]'::jsonb end
      ) p
  ) keys
  where k is not null and k <> 'phone:'
$$;

-- Jobs still match a customer by any stored phone. Customer import no longer
-- uses this broad key set to skip a row.
create or replace function public.hcp_customer_keys(c jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct k), '{}')
  from unnest(public.hcp_customer_auto_keys(c) || public.hcp_customer_phone_keys(c)) k
$$;

create or replace function public.import_hcp_customers(records jsonb, preview_token text default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  company uuid;
  batch uuid;
  item jsonb;
  auto_keys text[];
  phone_keys text[];
  additions jsonb[] := '{}';
  matched integer := 0;
  skipped integer := 0;
  token text;
  duplicates jsonb := '[]'::jsonb;
  possible jsonb := '[]'::jsonb;
  match_key text;
  soft_key text;
begin
  select org_id into company from public.members
    where user_id = auth.uid() and active order by created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can import customers';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text, 374));

  create temporary table hcp_auto (k text primary key) on commit drop;
  create temporary table hcp_phones (k text primary key) on commit drop;
  insert into pg_temp.hcp_auto
    select distinct unnest(public.hcp_customer_auto_keys(data))
    from public.customers where org_id = company and not deleted;
  insert into pg_temp.hcp_phones
    select distinct unnest(public.hcp_customer_phone_keys(data))
    from public.customers where org_id = company and not deleted;

  for item in select value from jsonb_array_elements(records) loop
    auto_keys := public.hcp_customer_auto_keys(item);
    phone_keys := public.hcp_customer_phone_keys(item);
    if cardinality(auto_keys) = 0 or nullif(trim(item->>'name'), '') is null then
      skipped := skipped + 1;
    elsif exists (select from pg_temp.hcp_auto where k = any(auto_keys)) then
      match_key := (select k from pg_temp.hcp_auto where k = any(auto_keys)
        order by (k like 'id:%') desc, (k like 'email:%') desc, k limit 1);
      duplicates := duplicates || jsonb_build_array(jsonb_build_object(
        'row', item->'row',
        'name', item->>'name',
        'reason', case
          when match_key like 'id:%' then 'HCP ID'
          when match_key like 'email:%' then 'email'
          else 'phone'
        end,
        'key', match_key
      ));
      insert into pg_temp.hcp_auto
        select k from unnest(auto_keys) k where k like 'id:%' on conflict do nothing;
      matched := matched + 1;
    else
      soft_key := (
        select k from pg_temp.hcp_phones
        where k = any(phone_keys)
          and k <> ('phone:' || coalesce(public.hcp_phone_key(item->>'phone'), ''))
        limit 1
      );
      if soft_key is null then
        soft_key := (
          select 'phone:' || public.hcp_phone_key(item->>'phone')
          where public.hcp_phone_key(item->>'phone') is not null
            and exists (
              select from pg_temp.hcp_phones p
              where p.k = 'phone:' || public.hcp_phone_key(item->>'phone')
            )
            and not exists (
              select from pg_temp.hcp_auto a
              where a.k = 'phone:' || public.hcp_phone_key(item->>'phone')
            )
        );
      end if;
      if soft_key is not null then
        possible := possible || jsonb_build_array(jsonb_build_object(
          'row', item->'row',
          'name', item->>'name',
          'reason', 'possible duplicate',
          'key', soft_key
        ));
      end if;
      insert into pg_temp.hcp_auto select unnest(auto_keys) on conflict do nothing;
      insert into pg_temp.hcp_phones select unnest(phone_keys) on conflict do nothing;
      additions := array_append(additions, item);
    end if;
  end loop;

  token := md5(company::text || records::text || additions::text || matched::text || possible::text);
  if preview_token is not null then
    if token <> preview_token then
      raise exception 'Customers changed. Preview the file again.';
    end if;
    batch := gen_random_uuid();
    insert into public.customers (org_id, id, data, hcp_batch_id, hcp_batch_at)
      select company, uid, (entry - 'row') || jsonb_build_object('id', uid, 'createdAt', now()), batch, now()
      from (select entry, gen_random_uuid()::text as uid from unnest(additions) entry) imported;
    insert into public.hcp_import_log (org_id, kind, action, batch_id, detail)
      values (company, 'customers', 'import', batch, jsonb_build_object(
        'added', cardinality(additions), 'matched', matched, 'skipped', skipped,
        'possible', possible));
  end if;
  return jsonb_build_object('added', cardinality(additions), 'matched', matched,
    'skipped', skipped, 'token', token, 'batch', batch, 'duplicates', duplicates,
    'possibleDuplicates', possible);
end
$$;
revoke all on function public.import_hcp_customers(jsonb, text) from public, anon;
grant execute on function public.import_hcp_customers(jsonb, text) to authenticated;

create or replace function public.undo_hcp_customers(batch uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  company uuid;
  target uuid;
  newest uuid;
  removed integer := 0;
  skipped jsonb := '[]'::jsonb;
  rec record;
  reason text;
begin
  select org_id into company from public.members
    where user_id = auth.uid() and active order by created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can undo imports';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text, 374));

  select l.batch_id into newest
    from public.hcp_import_log l
    where l.org_id = company and l.kind = 'customers' and l.action = 'import'
    order by l.created_at desc
    limit 1;
  target := coalesce(batch, newest);
  if target is null then
    return jsonb_build_object('removed', 0, 'skipped', '[]'::jsonb, 'batch', null);
  end if;
  if newest is null or target is distinct from newest then
    raise exception 'Undo the most recent customer import first.';
  end if;
  if exists (
    select from public.hcp_import_log l
    where l.org_id = company and l.kind = 'customers' and l.action = 'undo' and l.batch_id = target
  ) then
    raise exception 'This customer import was already undone.';
  end if;

  for rec in
    select c.id, c.data, c.created_at, c.updated_at
    from public.customers c
    where c.org_id = company and c.hcp_batch_id = target and not c.deleted
  loop
    reason := null;
    -- Insert does not fire customers.touch, so an untouched import still has
    -- created_at = updated_at. The trigger runs on UPDATE and bumps updated_at.
    if rec.updated_at is distinct from rec.created_at then
      reason := 'edited';
    elsif exists (select from public.quotes q where q.org_id = company and not q.deleted and q.data->>'customerId' = rec.id)
      or exists (select from public.jobs j where j.org_id = company and not j.deleted and j.data->>'customerId' = rec.id)
      or exists (select from public.invoices i where i.org_id = company and not i.deleted and i.data->>'customerId' = rec.id)
      or exists (select from public.equipment e where e.org_id = company and not e.deleted and e.data->>'customerId' = rec.id)
      or exists (select from public.photos p where p.org_id = company and not p.deleted and p.data->>'customerId' = rec.id)
      or exists (select from public.warranties w where w.org_id = company and not w.deleted and w.data->>'customerId' = rec.id)
    then
      reason := 'linked';
    end if;
    if reason is null then
      -- touch also sets updated_at. Set it here so a pulled delete does not
      -- depend on the trigger remaining in place.
      update public.customers set deleted = true, updated_at = now()
        where org_id = company and id = rec.id;
      removed := removed + 1;
    else
      skipped := skipped || jsonb_build_array(jsonb_build_object(
        'id', rec.id, 'name', rec.data->>'name', 'reason', reason));
    end if;
  end loop;

  insert into public.hcp_import_log (org_id, kind, action, batch_id, detail)
    values (company, 'customers', 'undo', target, jsonb_build_object('removed', removed, 'skipped', skipped));

  return jsonb_build_object('removed', removed, 'skipped', skipped, 'batch', target);
end
$$;
revoke all on function public.undo_hcp_customers(uuid) from public, anon;
grant execute on function public.undo_hcp_customers(uuid) to authenticated;

create or replace function public.latest_hcp_customer_batch()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  company uuid;
  newest uuid;
  imported_at timestamptz;
  live integer;
begin
  select m.org_id into company from public.members m
    where m.user_id = auth.uid() and m.active
    order by m.created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    return null;
  end if;

  select l.batch_id, l.created_at into newest, imported_at
    from public.hcp_import_log l
    where l.org_id = company and l.kind = 'customers' and l.action = 'import'
    order by l.created_at desc
    limit 1;
  if newest is null then
    return null;
  end if;
  if exists (
    select from public.hcp_import_log l
    where l.org_id = company and l.kind = 'customers' and l.action = 'undo' and l.batch_id = newest
  ) then
    return null;
  end if;

  select count(*)::int into live from public.customers c
    where c.org_id = company and c.hcp_batch_id = newest and not c.deleted;
  return jsonb_build_object('batch', newest, 'at', imported_at, 'customers', coalesce(live, 0));
end
$$;
revoke all on function public.latest_hcp_customer_batch() from public, anon;
grant execute on function public.latest_hcp_customer_batch() to authenticated;
