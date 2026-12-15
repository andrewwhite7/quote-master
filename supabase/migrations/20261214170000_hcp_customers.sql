-- Kept outside the synced JSON so normal edits retain batch provenance.
alter table public.customers add column hcp_batch_id uuid;

create function public.hcp_customer_keys(c jsonb) returns text[]
language sql immutable set search_path = '' as $$
  select array_remove(array[
    'id:' || nullif(trim(c->>'externalId'), ''),
    'email:' || nullif(lower(trim(c->>'email')), ''),
    'phone:' || nullif(regexp_replace(regexp_replace(c->>'phone', '[^0-9]', '', 'g'),
      '^1([0-9]{10})$', '\1'), '')
  ], null)
$$;

-- Null preview token is a dry run. Repeat the plan under the same company
-- lock at confirm time, rejecting a changed plan (including a company switch).
create function public.import_hcp_customers(records jsonb, preview_token text default null)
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
      -- A contact match can introduce a previously unseen HCP ID.
      -- Remember it for subsequent rows without changing the saved contact.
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
    insert into public.customers (org_id, id, data, hcp_batch_id)
      select company, uid, (entry - 'row') || jsonb_build_object('id', uid, 'createdAt', now()), batch
      from (select entry, gen_random_uuid()::text as uid from unnest(additions) entry) imported;
  end if;
  return jsonb_build_object('added', cardinality(additions), 'matched', matched,
    'skipped', skipped, 'token', token, 'batch', batch);
end
$$;
revoke all on function public.import_hcp_customers(jsonb, text) from public, anon;
grant execute on function public.import_hcp_customers(jsonb, text) to authenticated;
