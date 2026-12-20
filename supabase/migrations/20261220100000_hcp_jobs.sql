-- Housecall Pro completed-job history import (issue #472).
--
-- Dev migration only. Never run against production without Andrew's go-ahead.
--
-- Jobs land as completed historical rows with their original dates. Nothing
-- here sends email, SMS or notifications, creates invoices, or touches Stripe:
--   * no assigneeId, so record_job_assignment() queues nothing;
--   * no invoice rows (the HCP invoice number is kept on the job);
--   * status is always 'completed', so nothing joins Today's active queue.
-- Company comes from the owner's session, never from the client. The functions
-- are security invoker, so row level security still applies.

alter table public.jobs
  add column hcp_batch_id uuid,
  add column hcp_external_id text,
  add column hcp_batch_at timestamptz;

comment on column public.jobs.hcp_batch_id is
  'Housecall Pro jobs import batch that wrote this row. Outside the synced JSON.';
comment on column public.jobs.hcp_external_id is
  'De-dupe key from the import: id:<HCP job number> or cdt:<customer>|<day>|<cents>.';

-- A re-imported file cannot add the same job twice, even from two tabs.
create unique index jobs_hcp_external_id_key
  on public.jobs (org_id, hcp_external_id)
  where hcp_external_id is not null and not deleted;
create index jobs_hcp_batch_idx
  on public.jobs (org_id, hcp_batch_id)
  where hcp_batch_id is not null;

-- Null preview token is a dry run. Confirm repeats the plan under the same
-- company lock and rejects a changed plan (including a company switch).
--
-- Customer match, in order: HCP customer ID, email, phone (same keys the
-- customer import uses), then an exact name that belongs to exactly one saved
-- customer. No match creates one customer per person in the file, tagged with
-- the batch so undo can remove it.
create function public.import_hcp_jobs(records jsonb, preview_token text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid;
  batch uuid;
  item jsonb;
  cust jsonb;
  keys text[];
  found_id text;
  planned jsonb[] := '{}';
  new_customers jsonb[] := '{}';
  to_import integer := 0;
  duplicates integer := 0;
  matched integer := 0;
  created integer := 0;
  skipped integer := 0;
  token text;
begin
  select org_id into company from public.members
    where user_id = auth.uid() and active order by created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can import jobs';
  end if;
  if jsonb_typeof(records) is distinct from 'array' then
    raise exception 'Records must be a list';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text, 472));

  create temporary table hcp_job_seen (k text primary key) on commit drop;
  create temporary table hcp_job_cust (k text primary key, cid text not null) on commit drop;

  insert into pg_temp.hcp_job_seen
    select hcp_external_id from public.jobs
    where org_id = company and not deleted and hcp_external_id is not null;

  insert into pg_temp.hcp_job_cust
    select s.k, min(s.id) from (
      select id, unnest(public.hcp_customer_keys(data)) as k
      from public.customers where org_id = company and not deleted
    ) s group by s.k;
  insert into pg_temp.hcp_job_cust
    select 'name:' || lower(btrim(name)), min(id) from public.customers
    where org_id = company and not deleted and nullif(btrim(name), '') is not null
    group by 1 having count(*) = 1
    on conflict do nothing;

  for item in select value from jsonb_array_elements(records) loop
    cust := item->'customer';
    if jsonb_typeof(cust) is distinct from 'object'
       or nullif(btrim(item->>'dedupeKey'), '') is null
       or nullif(btrim(cust->>'name'), '') is null
       or jsonb_typeof(item->'totalCents') is distinct from 'number'
       or coalesce(item->>'totalCents', '') !~ '^-?[0-9]{1,15}$'
       or coalesce(item->>'completedDate', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      skipped := skipped + 1;
      continue;
    end if;
    if exists (select from pg_temp.hcp_job_seen where k = item->>'dedupeKey') then
      duplicates := duplicates + 1;
      continue;
    end if;
    insert into pg_temp.hcp_job_seen values (item->>'dedupeKey');

    keys := public.hcp_customer_keys(jsonb_build_object(
      'externalId', cust->>'externalId', 'email', cust->>'email', 'phone', cust->>'phone'));
    found_id := (
      select c.cid from pg_temp.hcp_job_cust c where c.k = any(keys)
      order by (c.k like 'id:%') desc, (c.k like 'email:%') desc, c.k limit 1
    );
    if found_id is null and cardinality(keys) = 0 then
      found_id := (select c.cid from pg_temp.hcp_job_cust c
        where c.k = 'name:' || lower(btrim(cust->>'name')));
    end if;
    if found_id is null then
      found_id := gen_random_uuid()::text;
      created := created + 1;
      new_customers := array_append(new_customers, jsonb_build_object(
        'id', found_id,
        'name', btrim(cust->>'name'),
        'phone', coalesce(cust->>'phone', ''),
        'email', coalesce(cust->>'email', ''),
        'address', coalesce(cust->>'address', ''),
        'notes', '',
        'externalId', coalesce(cust->>'externalId', '')));
      insert into pg_temp.hcp_job_cust select k, found_id from unnest(keys) k on conflict do nothing;
      if cardinality(keys) = 0 then
        insert into pg_temp.hcp_job_cust
          values ('name:' || lower(btrim(cust->>'name')), found_id) on conflict do nothing;
      end if;
    else
      matched := matched + 1;
    end if;
    planned := array_append(planned, item || jsonb_build_object('customerId', found_id));
    to_import := to_import + 1;
  end loop;

  -- Random customer ids are left out on purpose: they differ per call.
  token := md5(company::text || records::text || to_import || '/' || duplicates || '/'
    || matched || '/' || created || '/' || skipped);
  if preview_token is not null then
    if token <> preview_token then
      raise exception 'Jobs changed. Preview the file again.';
    end if;
    batch := gen_random_uuid();
    insert into public.customers (org_id, id, data, hcp_batch_id)
      select company, nc->>'id', nc || jsonb_build_object('createdAt', now()), batch
      from unnest(new_customers) nc;
    insert into public.jobs (org_id, id, data, hcp_batch_id, hcp_external_id, hcp_batch_at)
      select company, s.uid,
        jsonb_build_object(
          'id', s.uid,
          'createdAt', (s.p->>'completedDate') || 'T12:00:00.000Z',
          'updatedAt', (s.p->>'completedDate') || 'T12:00:00.000Z',
          'status', 'completed',
          'customer', jsonb_build_object(
            'name', btrim(s.p #>> '{customer,name}'),
            'phone', coalesce(s.p #>> '{customer,phone}', ''),
            'email', coalesce(s.p #>> '{customer,email}', ''),
            'address', coalesce(s.p #>> '{customer,address}', '')),
          'customerId', s.p->>'customerId',
          'serviceAddress', coalesce(s.p #>> '{customer,address}', ''),
          'description', coalesce(s.p->>'description', ''),
          'items', '[]'::jsonb,
          'scheduledDate', s.p->>'completedDate',
          'arrivalWindow', '',
          'assigneeId', '',
          'assigneeName', '',
          'completedAt', (s.p->>'completedDate') || 'T12:00:00.000Z',
          'historical', jsonb_build_object(
            'source', 'hcp',
            'externalId', coalesce(s.p->>'externalId', ''),
            'invoiceNumber', coalesce(s.p->>'invoiceNumber', ''),
            'totalCents', (s.p->>'totalCents')::bigint,
            'batch', batch)),
        batch, s.p->>'dedupeKey', now()
      from (select p, gen_random_uuid()::text as uid from unnest(planned) p) s;
  end if;

  return jsonb_build_object(
    'toImport', to_import, 'duplicates', duplicates, 'matched', matched,
    'created', created, 'skipped', skipped, 'token', token, 'batch', batch);
end
$$;
revoke all on function public.import_hcp_jobs(jsonb, text) from public, anon;
grant execute on function public.import_hcp_jobs(jsonb, text) to authenticated;

-- Soft-deletes the batch's jobs, then the customers it created if nothing else
-- uses them. A job someone has edited since import (rev > 0) stays, and so
-- does a customer who was edited or is used by a job or quote outside the batch.
create function public.undo_hcp_jobs(batch uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid;
  removed integer := 0;
  kept integer := 0;
  customers_removed integer := 0;
begin
  if batch is null then
    raise exception 'Batch is required';
  end if;
  select org_id into company from public.members
    where user_id = auth.uid() and active order by created_at limit 1;
  if company is null or public.my_role(company) is distinct from 'owner' then
    raise insufficient_privilege using message = 'Only company owners can undo imports';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text, 472));

  update public.jobs j set deleted = true
    where j.org_id = company and j.hcp_batch_id = batch and not j.deleted and j.rev = 0;
  get diagnostics removed = row_count;
  select count(*) into kept from public.jobs j
    where j.org_id = company and j.hcp_batch_id = batch and not j.deleted;

  update public.customers c set deleted = true
    where c.org_id = company and c.hcp_batch_id = batch and not c.deleted
      and c.updated_at = c.created_at
      and not exists (select from public.jobs j
        where j.org_id = company and not j.deleted and j.data->>'customerId' = c.id)
      and not exists (select from public.quotes q
        where q.org_id = company and not q.deleted and q.data->>'customerId' = c.id);
  get diagnostics customers_removed = row_count;

  return jsonb_build_object('removed', removed, 'kept', kept, 'customersRemoved', customers_removed);
end
$$;
revoke all on function public.undo_hcp_jobs(uuid) from public, anon;
grant execute on function public.undo_hcp_jobs(uuid) to authenticated;

-- Recent batches that still have live jobs, newest first, for "Undo last import".
create function public.hcp_job_batches()
returns table (batch uuid, imported_at timestamptz, jobs bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select j.hcp_batch_id, max(j.hcp_batch_at), count(*)
  from public.jobs j
  where j.hcp_batch_id is not null and not j.deleted
    and public.my_role(j.org_id) = 'owner'
  group by j.hcp_batch_id
  order by max(j.hcp_batch_at) desc
  limit 5
$$;
revoke all on function public.hcp_job_batches() from public, anon;
grant execute on function public.hcp_job_batches() to authenticated;

-- Techs see imported jobs (no assignee) but never historical revenue or HCP
-- invoice numbers. Strip `historical` on the way out; keep the saved copy when
-- a tech edits the job so those fields are not wiped. Grants are unchanged.
create or replace function public.job_without_money(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  clean jsonb := public.without_costs(value) - 'invoiceId' - 'historical';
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

create or replace function public.merge_job_private(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb := public.job_without_money(new_data);
begin
  result := jsonb_set(result, '{items}', public.merge_line_private(old_data -> 'items', result -> 'items', true));
  if old_data ? 'invoiceId' then result := result || jsonb_build_object('invoiceId', old_data -> 'invoiceId'); end if;
  if old_data ? 'historical' then result := result || jsonb_build_object('historical', old_data -> 'historical'); end if;
  return result;
end
$$;
