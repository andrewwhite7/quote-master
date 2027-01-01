-- Techs collect payment on a job invoice, but invoice item cost lives inside
-- the JSON `data` column. A column grant cannot hide one JSON key, and owners
-- and techs share the authenticated role, so a tech SELECT of public.invoices
-- returns cost. #622 left that read in place because a tech payment upload
-- sent the same JSON back, and the payment guard refused a row whose cost
-- had been stripped.
--
-- This migration:
-- 1. Stops techs selecting or updating public.invoices.
-- 2. Lets techs read assigned job invoices through tech_invoice_rows, with
--    cost and partsCost removed.
-- 3. Lets techs record a payment through tech_record_invoice_payment, which
--    keeps the stored cost and every other office field.
--
-- Owners and admins are unchanged. Forward-only. Dev first. Not production.

create or replace function public.tech_invoice_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, number integer, data jsonb, deleted boolean, updated_at timestamptz, rev bigint)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return query
    select i.id, i.number, public.without_costs(i.data), i.deleted, i.updated_at, i.rev
    from public.invoices as i
    where i.org_id = p_org_id
      and public.tech_may_read_job_invoice(i.org_id, i.data ->> 'jobId')
      and (p_since is null or i.updated_at >= p_since)
    order by i.updated_at
    limit 1000;
end
$$;

create or replace function public.tech_record_invoice_payment(
  p_org_id uuid,
  p_id text,
  p_data jsonb,
  p_rev bigint default null
)
returns table (id text, number integer, data jsonb, rev bigint, updated_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  old_row public.invoices%rowtype;
  old_pays jsonb;
  new_pays jsonb;
  next_data jsonb;
  i integer;
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  select * into old_row
  from public.invoices inv
  where inv.org_id = p_org_id and inv.id = p_id
  for update;

  if not found or old_row.deleted then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;
  if not public.tech_may_read_job_invoice(p_org_id, old_row.data ->> 'jobId') then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;
  if p_rev is not null and p_rev <> old_row.rev then
    return;
  end if;

  old_pays := case when jsonb_typeof(old_row.data -> 'payments') = 'array' then old_row.data -> 'payments' else '[]'::jsonb end;
  new_pays := case when jsonb_typeof(p_data -> 'payments') = 'array' then p_data -> 'payments' else '[]'::jsonb end;
  if jsonb_array_length(new_pays) <= jsonb_array_length(old_pays) then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;
  for i in 0 .. jsonb_array_length(old_pays) - 1 loop
    if new_pays -> i is distinct from old_pays -> i then
      raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
    end if;
  end loop;

  -- Keep every stored field, including item cost. Only the payment list and
  -- the client clock move; normalize_invoice_payments sets status and the
  -- legacy payment object.
  next_data := old_row.data;
  next_data := jsonb_set(next_data, '{payments}', new_pays);
  if p_data ? 'updatedAt' then
    next_data := jsonb_set(next_data, '{updatedAt}', p_data -> 'updatedAt');
  end if;

  update public.invoices as inv
  set data = next_data, updated_by = auth.uid()
  where inv.org_id = p_org_id and inv.id = p_id;

  return query
    select inv.id, inv.number, public.without_costs(inv.data), inv.rev, inv.updated_at
    from public.invoices as inv
    where inv.org_id = p_org_id and inv.id = p_id;
end
$$;

revoke all on function public.tech_invoice_rows(uuid, timestamptz) from public, anon;
revoke all on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_invoice_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) to authenticated;

-- Raw invoice rows, including item cost, stay office-only. Tech reads and
-- payment writes go through the functions above.
drop policy if exists "techs read job invoices" on public.invoices;
drop policy if exists "techs edit job invoices" on public.invoices;
