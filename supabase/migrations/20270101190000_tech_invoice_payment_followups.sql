-- Follow-ups for tech invoice payments (#628).
--
-- 1. A payment the office deleted must not come back when an offline tech
--    resends a list that still contains it. Tombstone the removed key.
-- 2. tech_record_invoice_payment stamps updatedAt with server time instead of
--    trusting the client's clock.
-- 3. Owners and admins may remove a payment. A stale copy still cannot: the
--    revision check drops an out-of-date upload before this merge. Service
--    role updates keep the old never-remove merge.
--
-- Forward-only. Dev first. Not production. Does not change RLS.

create table if not exists public.invoice_payment_tombstones (
  org_id uuid not null,
  invoice_id text not null,
  payment_key text not null,
  deleted_at timestamptz not null default now(),
  primary key (org_id, invoice_id, payment_key)
);

alter table public.invoice_payment_tombstones enable row level security;
revoke all on public.invoice_payment_tombstones from public, anon, authenticated;

create or replace function public.normalize_invoice_payments()
returns trigger language plpgsql
set search_path = public
as $$
declare
  pays jsonb;
  paid numeric;
  total numeric;
  last_p jsonb;
  incoming jsonb;
begin
  incoming := public.merge_payments(
    case when jsonb_typeof(new.data -> 'payments') = 'array' then new.data -> 'payments' else '[]'::jsonb end,
    case when jsonb_typeof(new.data -> 'payment') = 'object' then jsonb_build_array(new.data -> 'payment') else '[]'::jsonb end
  );
  -- Office staff saving the current revision may remove a payment. Everyone
  -- else, including a service-role write with no JWT, still cannot erase one.
  if public.my_role(new.org_id) in ('owner', 'admin') then
    pays := incoming;
  else
    pays := public.merge_payments(incoming, public.invoice_payments(old.data));
  end if;
  new.data := jsonb_set(new.data, '{payments}', pays);

  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(pays) p;
  total := coalesce((new.data ->> 'total')::numeric, 0);

  if paid > total + 0.005 and jsonb_array_length(public.invoice_payments(old.data)) > 0 then
    pays := public.invoice_payments(old.data);
    new.data := jsonb_set(new.data, '{payments}', pays);
    select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(pays) p;
  end if;

  select p into last_p from jsonb_array_elements(pays) p order by p ->> 'at' desc, payment_key(p) desc limit 1;

  if paid >= total - 0.005 and paid > 0 then
    new.data := jsonb_set(new.data, '{status}', '"paid"');
    new.data := jsonb_set(new.data, '{payment}', coalesce(last_p, '{}'::jsonb) || jsonb_build_object('amount', paid));
  elsif paid > 0 then
    new.data := jsonb_set(new.data, '{status}', '"partial"');
    new.data := new.data - 'payment';
  else
    new.data := jsonb_set(new.data, '{status}', '"unpaid"');
    new.data := new.data - 'payment';
  end if;
  return new;
end
$$;

create or replace function public.touch_invoice_payment_tombstones()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  old_pay jsonb;
  new_pay jsonb;
  old_key text;
  still_there boolean;
begin
  for old_pay in select value from jsonb_array_elements(public.invoice_payments(old.data)) loop
    old_key := public.payment_key(old_pay);
    still_there := false;
    for new_pay in select value from jsonb_array_elements(public.invoice_payments(new.data)) loop
      if public.payment_key(new_pay) = old_key then
        still_there := true;
        exit;
      end if;
    end loop;
    if not still_there and old_key is not null then
      insert into public.invoice_payment_tombstones (org_id, invoice_id, payment_key)
      values (new.org_id, new.id, old_key)
      on conflict (org_id, invoice_id, payment_key) do update set deleted_at = now();
    end if;
  end loop;

  delete from public.invoice_payment_tombstones t
  where t.org_id = new.org_id and t.invoice_id = new.id
    and exists (
      select 1 from jsonb_array_elements(public.invoice_payments(new.data)) p
      where public.payment_key(p.value) = t.payment_key
    );
  return new;
end
$$;

drop trigger if exists c_invoice_payment_tombstones on public.invoices;
create trigger c_invoice_payment_tombstones
  after update on public.invoices
  for each row execute function public.touch_invoice_payment_tombstones();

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
  incoming jsonb;
  next_pays jsonb;
  next_data jsonb;
  pay jsonb;
  old_pay jsonb;
  seen boolean;
  skipped_tombstone boolean := false;
  stamp text;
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
  incoming := case when jsonb_typeof(p_data -> 'payments') = 'array' then p_data -> 'payments' else '[]'::jsonb end;
  next_pays := old_pays;

  for pay in select value from jsonb_array_elements(incoming) loop
    seen := false;
    for old_pay in select value from jsonb_array_elements(old_pays) loop
      if public.payment_key(old_pay) = public.payment_key(pay) then
        seen := true;
        exit;
      end if;
    end loop;
    if not seen then
      if exists (
        select 1 from public.invoice_payment_tombstones t
        where t.org_id = p_org_id and t.invoice_id = p_id and t.payment_key = public.payment_key(pay)
      ) then
        skipped_tombstone := true;
        continue;
      end if;
      next_pays := next_pays || jsonb_build_array(pay);
    end if;
  end loop;

  if jsonb_array_length(next_pays) <= jsonb_array_length(old_pays) then
    -- A stale list that only resent a deleted payment is not a new payment.
    -- Return the current row so the device can drop the tombstoned payment.
    if skipped_tombstone then
      return query
        select inv.id, inv.number, public.without_costs(inv.data), inv.rev, inv.updated_at
        from public.invoices as inv
        where inv.org_id = p_org_id and inv.id = p_id;
      return;
    end if;
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;

  stamp := to_char(timezone('utc', clock_timestamp()), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  next_data := old_row.data;
  next_data := jsonb_set(next_data, '{payments}', next_pays);
  next_data := jsonb_set(next_data, '{updatedAt}', to_jsonb(stamp));

  update public.invoices as inv
  set data = next_data, updated_by = auth.uid()
  where inv.org_id = p_org_id and inv.id = p_id;

  return query
    select inv.id, inv.number, public.without_costs(inv.data), inv.rev, inv.updated_at
    from public.invoices as inv
    where inv.org_id = p_org_id and inv.id = p_id;
end
$$;

revoke all on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) to authenticated;
revoke all on function public.touch_invoice_payment_tombstones() from public, anon, authenticated;
