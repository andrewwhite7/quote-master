-- List edited Housecall Pro price book and job rows that undo skipped, and log
-- the undo. Dev first. Never run against production without Andrew's go-ahead.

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
  skipped jsonb := '[]'::jsonb;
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'name', c.data->>'name', 'reason', 'edited'
  )), '[]'::jsonb)
  into skipped
  from public.catalog_items c
  where c.org_id = company
    and c.hcp_batch_id = batch
    and not c.deleted
    and c.updated_at is distinct from c.hcp_batch_at;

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

  insert into public.hcp_import_log (org_id, kind, action, batch_id, detail)
    values (company, 'pricebook', 'undo', batch, jsonb_build_object(
      'removed', coalesce(removed, 0), 'restored', coalesce(restored, 0), 'skipped', skipped));

  return jsonb_build_object(
    'restored', coalesce(restored, 0),
    'removed', coalesce(removed, 0),
    'applied', coalesce(applied, '[]'::jsonb),
    'skipped', coalesce(skipped, '[]'::jsonb));
end
$$;
revoke all on function public.undo_hcp_pricebook(uuid) from public, anon;
grant execute on function public.undo_hcp_pricebook(uuid) to authenticated;

create or replace function public.undo_hcp_jobs(batch uuid)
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
  skipped jsonb := '[]'::jsonb;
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

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', j.id, 'name', coalesce(j.data->>'customerName', j.data->'customer'->>'name'), 'reason', 'edited'
  )), '[]'::jsonb)
  into skipped
  from public.jobs j
  where j.org_id = company and j.hcp_batch_id = batch and not j.deleted and j.rev <> 0;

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

  insert into public.hcp_import_log (org_id, kind, action, batch_id, detail)
    values (company, 'jobs', 'undo', batch, jsonb_build_object(
      'removed', removed, 'kept', kept, 'customersRemoved', customers_removed, 'skipped', skipped));

  return jsonb_build_object('removed', removed, 'kept', kept, 'customersRemoved', customers_removed, 'skipped', skipped);
end
$$;
revoke all on function public.undo_hcp_jobs(uuid) from public, anon;
grant execute on function public.undo_hcp_jobs(uuid) to authenticated;
