-- Housecall Pro customer import hardening: extra phone match keys, in-app undo,
-- and an undo log. Dev first. Never run against production without Andrew's go-ahead.
--
-- Company comes from the owner's session. Functions stay security invoker so
-- row level security still applies.

alter table public.customers add column if not exists hcp_batch_at timestamptz;

create table if not exists public.hcp_import_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('customers', 'pricebook', 'jobs')),
  action text not null check (action in ('import', 'undo')),
  batch_id uuid,
  actor uuid default auth.uid() references auth.users(id) on delete set null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists hcp_import_log_org_idx on public.hcp_import_log (org_id, created_at desc);
alter table public.hcp_import_log enable row level security;
drop policy if exists "owners read hcp import log" on public.hcp_import_log;
create policy "owners read hcp import log" on public.hcp_import_log
  for select to authenticated using (public.my_role(org_id) = 'owner');
drop policy if exists "owners write hcp import log" on public.hcp_import_log;
create policy "owners write hcp import log" on public.hcp_import_log
  for insert to authenticated with check (public.my_role(org_id) = 'owner');
revoke all on public.hcp_import_log from anon, authenticated;
grant select, insert on public.hcp_import_log to authenticated;

create or replace function public.hcp_phone_key(raw text) returns text
language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(regexp_replace(coalesce(raw, ''), '[^0-9]', '', 'g'),
    '^1([0-9]{10})$', '\1'), '')
$$;

create or replace function public.hcp_customer_keys(c jsonb) returns text[]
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
  where k is not null and k not in ('id:', 'email:', 'phone:')
$$;

create or replace function public.import_hcp_customers(records jsonb, preview_token text default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  company uuid;
  batch uuid;
  item jsonb;
  keys text[];
  additions jsonb[] := '{}';
  matched integer := 0;
  skipped integer := 0;
  token text;
  duplicates jsonb := '[]'::jsonb;
  match_key text;
begin
  select org_id into company from public.members
    where user_id = auth.uid() and active order by created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can import customers';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text, 374));

  create temporary table hcp_seen (k text primary key) on commit drop;
  insert into pg_temp.hcp_seen
    select distinct unnest(public.hcp_customer_keys(data))
    from public.customers where org_id = company and not deleted;

  for item in select value from jsonb_array_elements(records) loop
    keys := public.hcp_customer_keys(item);
    if cardinality(keys) = 0 or nullif(trim(item->>'name'), '') is null then
      skipped := skipped + 1;
    elsif exists (select from pg_temp.hcp_seen where k = any(keys)) then
      match_key := (select k from pg_temp.hcp_seen where k = any(keys)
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
      insert into pg_temp.hcp_seen
        select k from unnest(keys) k where k like 'id:%' on conflict do nothing;
      matched := matched + 1;
    else
      insert into pg_temp.hcp_seen select unnest(keys);
      additions := array_append(additions, item);
    end if;
  end loop;

  token := md5(company::text || records::text || additions::text || matched::text);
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
        'added', cardinality(additions), 'matched', matched, 'skipped', skipped));
  end if;
  return jsonb_build_object('added', cardinality(additions), 'matched', matched,
    'skipped', skipped, 'token', token, 'batch', batch, 'duplicates', duplicates);
end
$$;
revoke all on function public.import_hcp_customers(jsonb, text) from public, anon;
grant execute on function public.import_hcp_customers(jsonb, text) to authenticated;

-- Soft-delete the most recent customer batch. Edited or linked rows stay and
-- are listed. Pass the batch id from the confirmation, or null for the newest.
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

  select c.hcp_batch_id into newest
    from public.customers c
    where c.org_id = company and c.hcp_batch_id is not null and not c.deleted
    order by coalesce(c.hcp_batch_at, c.created_at) desc
    limit 1;
  target := coalesce(batch, newest);
  if target is null then
    return jsonb_build_object('removed', 0, 'skipped', '[]'::jsonb, 'batch', null);
  end if;
  if newest is not null and target is distinct from newest then
    raise exception 'Undo the most recent customer import first.';
  end if;

  for rec in
    select c.id, c.data, c.created_at, c.updated_at
    from public.customers c
    where c.org_id = company and c.hcp_batch_id = target and not c.deleted
  loop
    reason := null;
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
      update public.customers set deleted = true where org_id = company and id = rec.id;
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
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'batch', c.hcp_batch_id,
    'at', max(coalesce(c.hcp_batch_at, c.created_at)),
    'customers', count(*)::int
  )
  from public.customers c
  where c.hcp_batch_id is not null and not c.deleted
    and c.org_id = (
      select m.org_id from public.members m
      where m.user_id = auth.uid() and m.active
      order by m.created_at limit 1
    )
    and public.my_role(c.org_id) = 'owner'
  group by c.hcp_batch_id
  order by max(coalesce(c.hcp_batch_at, c.created_at)) desc
  limit 1
$$;
revoke all on function public.latest_hcp_customer_batch() from public, anon;
grant execute on function public.latest_hcp_customer_batch() to authenticated;
