-- Issue #553. A job approved from a quote with no customer could be completed
-- and invoiced. The invoice and warranty kept that empty snapshot, so they
-- showed "No name", warranty lookup by customer failed, and attaching the
-- customer on the job later did not update those records.
--
-- This migration:
--   1. Refuses a new transition into completed/invoiced/paid, and a new
--      invoice, when the job has no customer. Existing nameless finished
--      jobs can still be edited so the customer can be attached.
--   2. Copies a job's customer onto its invoice and job warranty when the
--      job customer is set or corrected. Invoice totals and payments are
--      not touched. A warranty transferred to a different customer is left
--      alone. Tenant isolation is the job's org_id.
--   3. Backfills existing invoices and warranties from their jobs. Safe to
--      run more than once.
--
-- Apply on the dev project first. Do not apply this to production from a
-- coding session.

create or replace function public.job_has_customer(p_data jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(nullif(btrim(p_data -> 'customer' ->> 'name'), ''), '') <> ''
      or coalesce(nullif(btrim(p_data ->> 'customerId'), ''), '') <> '';
$$;

create or replace function public.job_customer_snapshot(p_data jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object(
    'name', coalesce(p_data -> 'customer' ->> 'name', ''),
    'phone', coalesce(p_data -> 'customer' ->> 'phone', ''),
    'email', coalesce(p_data -> 'customer' ->> 'email', ''),
    'address', coalesce(p_data -> 'customer' ->> 'address', '')
  );
$$;

create or replace function public.require_job_customer_to_finish()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  finished text[] := array['completed', 'invoiced', 'paid'];
  new_status text := coalesce(new.data ->> 'status', '');
  old_status text := case when tg_op = 'UPDATE' then coalesce(old.data ->> 'status', '') else '' end;
begin
  if new.deleted then
    return new;
  end if;
  if new_status = any (finished)
     and (tg_op = 'INSERT' or not (old_status = any (finished)))
     and not public.job_has_customer(new.data) then
    raise exception 'Add a customer before completing or invoicing this job'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists require_job_customer_to_finish on public.jobs;
create trigger require_job_customer_to_finish
  before insert or update on public.jobs
  for each row execute function public.require_job_customer_to_finish();

create or replace function public.require_invoice_job_customer()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  job jsonb;
begin
  if new.deleted then
    return new;
  end if;
  select j.data into job
  from public.jobs j
  where j.org_id = new.org_id
    and j.id = coalesce(new.data ->> 'jobId', '')
    and not j.deleted;
  if job is not null and not public.job_has_customer(job) then
    raise exception 'Add a customer before completing or invoicing this job'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists require_invoice_job_customer on public.invoices;
create trigger require_invoice_job_customer
  before insert on public.invoices
  for each row execute function public.require_invoice_job_customer();

-- Copy one job's customer onto its invoice and job warranty. security definer
-- so a tech attaching a customer on an assigned job still updates office
-- invoices and the warranty customer the tech is otherwise not allowed to edit.
create or replace function public.sync_job_customer_records(p_org_id uuid, p_job_id text, p_job jsonb, p_previous_customer_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  snap jsonb := public.job_customer_snapshot(p_job);
  cust_id text := nullif(btrim(p_job ->> 'customerId'), '');
  stamp text := to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  inv record;
  war record;
  held text;
  next_inv jsonb;
  next_war jsonb;
begin
  if p_org_id is null or coalesce(p_job_id, '') = '' or not public.job_has_customer(p_job) then
    return;
  end if;

  perform set_config('squatch.sync_job_customer', '1', true);

  for inv in
    select i.id, i.data
    from public.invoices i
    where i.org_id = p_org_id
      and not i.deleted
      and i.data ->> 'jobId' = p_job_id
  loop
    next_inv := inv.data || jsonb_build_object('customer', snap, 'updatedAt', stamp);
    if cust_id is not null then
      next_inv := next_inv || jsonb_build_object('customerId', cust_id);
    else
      next_inv := next_inv - 'customerId';
    end if;
    if next_inv -> 'customer' is distinct from inv.data -> 'customer'
       or coalesce(next_inv ->> 'customerId', '') is distinct from coalesce(inv.data ->> 'customerId', '') then
      -- Keep totals, payments, items, and status exactly as stored.
      update public.invoices
        set data = next_inv
        where org_id = p_org_id and id = inv.id;
    end if;
  end loop;

  for war in
    select w.id, w.data
    from public.warranties w
    where w.org_id = p_org_id
      and not w.deleted
      and w.data ->> 'jobId' = p_job_id
  loop
    held := nullif(btrim(war.data ->> 'customerId'), '');
    if held is not null
       and held is distinct from cust_id
       and held is distinct from nullif(btrim(p_previous_customer_id), '')
       and coalesce(nullif(btrim(war.data -> 'customer' ->> 'name'), ''), '') <> '' then
      continue;
    end if;
    if coalesce(war.data ->> 'source', 'job') not in ('job', '')
       and war.id is distinct from ('w_' || p_job_id) then
      continue;
    end if;
    next_war := war.data || jsonb_build_object('customer', snap, 'updatedAt', stamp);
    if cust_id is not null then
      next_war := next_war || jsonb_build_object('customerId', cust_id);
    else
      next_war := next_war - 'customerId';
    end if;
    if next_war -> 'customer' is distinct from war.data -> 'customer'
       or coalesce(next_war ->> 'customerId', '') is distinct from coalesce(war.data ->> 'customerId', '') then
      update public.warranties
        set data = next_war
        where org_id = p_org_id and id = war.id;
    end if;
  end loop;

  perform set_config('squatch.sync_job_customer', '0', true);
end
$$;

create or replace function public.sync_job_customer_after_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  previous text := case when tg_op = 'UPDATE' then old.data ->> 'customerId' else null end;
begin
  if new.deleted then
    return new;
  end if;
  if public.job_has_customer(new.data)
     and (
       tg_op = 'INSERT'
       or old.data -> 'customer' is distinct from new.data -> 'customer'
       or coalesce(old.data ->> 'customerId', '') is distinct from coalesce(new.data ->> 'customerId', '')
     ) then
    perform public.sync_job_customer_records(new.org_id, new.id, new.data, previous);
  end if;
  return new;
end
$$;

drop trigger if exists sync_job_customer_after_write on public.jobs;
create trigger sync_job_customer_after_write
  after insert or update on public.jobs
  for each row execute function public.sync_job_customer_after_write();

-- Tech warranty writes normally cannot change the customer. The job-customer
-- sync above is the one path that may, and only to follow the job.
create or replace function public.warranty_guard_tech_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  merged jsonb;
begin
  if public.my_role(new.org_id) is distinct from 'tech' then
    return new;
  end if;
  if current_setting('squatch.sync_job_customer', true) = '1' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.data := public.warranty_record_for_tech_insert(new.org_id, new.id, new.data);
    return new;
  end if;
  if public.warranty_tech_update_is_supersede(old.data, new.data) then
    return new;
  end if;
  merged := public.merge_warranty_for_tech(old.data, new.data);
  if merged is distinct from new.data then
    raise exception 'tech cannot change warranty terms' using errcode = '42501';
  end if;
  return new;
end
$$;

-- Backfill: jobs that already have a customer, invoices and warranties that do not.
do $$
declare
  job record;
begin
  for job in
    select j.org_id, j.id, j.data
    from public.jobs j
    where not j.deleted
      and public.job_has_customer(j.data)
  loop
    perform public.sync_job_customer_records(job.org_id, job.id, job.data, job.data ->> 'customerId');
  end loop;
end
$$;

revoke execute on function public.job_has_customer(jsonb) from public, anon;
grant execute on function public.job_has_customer(jsonb) to authenticated;
revoke execute on function public.job_customer_snapshot(jsonb) from public, anon, authenticated;
revoke execute on function public.sync_job_customer_records(uuid, text, jsonb, text) from public, anon, authenticated;
