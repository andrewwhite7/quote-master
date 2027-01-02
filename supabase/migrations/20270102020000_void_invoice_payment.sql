-- Office void of a mistaken recorded payment (#636).
--
-- Void, not delete: the payment stays on the invoice with who, when, and why.
-- Paid total, balance, status, and reports ignore voided rows.
-- Reuses invoice_payment_tombstones from #631 so an offline tech resend
-- cannot restore a voided payment as active.
-- Card / Stripe payments cannot be voided in-app.
--
-- Forward-only. Dev first. Not production. RLS stays enabled.
-- Do not apply this from the coding agent.

create or replace function public.payment_is_voided(p jsonb)
returns boolean language sql immutable
set search_path = public
as $$ select coalesce(p ->> 'voidedAt', '') <> '' $$;

create or replace function public.payment_is_card(p jsonb)
returns boolean language sql immutable
set search_path = public
as $$
  select coalesce(p ->> 'method', '') = 'card'
      or coalesce(p ->> 'by', '') = 'stripe'
      or coalesce(p -> 'stripe' ->> 'sessionId', '') <> ''
      or coalesce(p -> 'stripe' ->> 'paymentIntentId', '') <> ''
$$;

create or replace function public.active_invoice_payments(d jsonb)
returns jsonb language sql immutable
set search_path = public
as $$
  select coalesce(jsonb_agg(p order by p ->> 'at', public.payment_key(p)), '[]'::jsonb)
  from jsonb_array_elements(public.invoice_payments(d)) p
  where not public.payment_is_voided(p)
$$;

-- Keep a voided payment voided, even if a stale copy sends it as active.
create or replace function public.keep_voided_payments(pays jsonb, old_data jsonb)
returns jsonb language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb := coalesce(pays, '[]'::jsonb);
  old_pay jsonb;
  cur jsonb;
  next jsonb := '[]'::jsonb;
  found boolean;
  key text;
begin
  for old_pay in select value from jsonb_array_elements(public.invoice_payments(old_data)) loop
    if not public.payment_is_voided(old_pay) then
      continue;
    end if;
    key := public.payment_key(old_pay);
    found := false;
    next := '[]'::jsonb;
    for cur in select value from jsonb_array_elements(result) loop
      if public.payment_key(cur) = key then
        next := next || jsonb_build_array(cur || jsonb_build_object(
          'voidedAt', old_pay -> 'voidedAt',
          'voidedBy', coalesce(old_pay -> 'voidedBy', cur -> 'voidedBy'),
          'voidReason', coalesce(old_pay -> 'voidReason', cur -> 'voidReason')
        ));
        found := true;
      else
        next := next || jsonb_build_array(cur);
      end if;
    end loop;
    if not found then
      next := next || jsonb_build_array(old_pay);
    end if;
    result := next;
  end loop;

  -- A newly voided incoming payment keeps its own void fields.
  next := '[]'::jsonb;
  for cur in select value from jsonb_array_elements(result) loop
    next := next || jsonb_build_array(cur);
  end loop;
  return coalesce((
    select jsonb_agg(p order by p ->> 'at', public.payment_key(p))
    from jsonb_array_elements(next) p
  ), '[]'::jsonb);
end
$$;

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
  pays := public.keep_voided_payments(pays, old.data);
  new.data := jsonb_set(new.data, '{payments}', pays);

  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid
  from jsonb_array_elements(pays) p
  where not public.payment_is_voided(p);
  total := coalesce((new.data ->> 'total')::numeric, 0);

  if paid > total + 0.005 and jsonb_array_length(public.active_invoice_payments(old.data)) > 0 then
    pays := public.invoice_payments(old.data);
    pays := public.keep_voided_payments(pays, old.data);
    new.data := jsonb_set(new.data, '{payments}', pays);
    select coalesce(sum((p ->> 'amount')::numeric), 0) into paid
    from jsonb_array_elements(pays) p
    where not public.payment_is_voided(p);
  end if;

  select p into last_p
  from jsonb_array_elements(pays) p
  where not public.payment_is_voided(p)
  order by p ->> 'at' desc, payment_key(p) desc
  limit 1;

  if paid >= total - 0.005 and paid > 0 then
    new.data := jsonb_set(new.data, '{status}', '"paid"');
    new.data := jsonb_set(new.data, '{payment}', coalesce(last_p, '{}'::jsonb) || jsonb_build_object('amount', paid));
  elsif paid > 0 then
    new.data := jsonb_set(new.data, '{status}', '"partial"');
    new.data := new.data - 'payment';
  else
    new.data := jsonb_set(new.data, '{status}', case when total <= 0.005 then '"paid"'::jsonb else '"unpaid"'::jsonb end);
    new.data := new.data - 'payment';
  end if;
  -- A $0 invoice with no payment stays unpaid, matching the previous trigger.
  if paid <= 0 and total <= 0.005 then
    new.data := jsonb_set(new.data, '{status}', '"unpaid"');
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
  still_active boolean;
begin
  for old_pay in select value from jsonb_array_elements(public.invoice_payments(old.data)) loop
    old_key := public.payment_key(old_pay);
    still_active := false;
    for new_pay in select value from jsonb_array_elements(public.invoice_payments(new.data)) loop
      if public.payment_key(new_pay) = old_key and not public.payment_is_voided(new_pay) then
        still_active := true;
        exit;
      end if;
    end loop;
    if not still_active and old_key is not null then
      insert into public.invoice_payment_tombstones (org_id, invoice_id, payment_key)
      values (new.org_id, new.id, old_key)
      on conflict (org_id, invoice_id, payment_key) do update set deleted_at = now();
    end if;
  end loop;

  -- Tombstone a payment that arrived already voided.
  for new_pay in select value from jsonb_array_elements(public.invoice_payments(new.data)) loop
    if public.payment_is_voided(new_pay) and public.payment_key(new_pay) is not null then
      insert into public.invoice_payment_tombstones (org_id, invoice_id, payment_key)
      values (new.org_id, new.id, public.payment_key(new_pay))
      on conflict (org_id, invoice_id, payment_key) do update set deleted_at = now();
    end if;
  end loop;

  delete from public.invoice_payment_tombstones t
  where t.org_id = new.org_id and t.invoice_id = new.id
    and exists (
      select 1 from jsonb_array_elements(public.invoice_payments(new.data)) p
      where public.payment_key(p.value) = t.payment_key
        and not public.payment_is_voided(p.value)
    );
  return new;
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
    -- A tech cannot void a live payment. A copy of an already voided row is ignored.
    if public.payment_is_voided(pay) then
      if exists (
        select 1 from jsonb_array_elements(old_pays) oldp
        where public.payment_key(oldp.value) = public.payment_key(pay)
          and public.payment_is_voided(oldp.value)
      ) then
        skipped_tombstone := true;
        continue;
      end if;
      raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
    end if;
    seen := false;
    for old_pay in select value from jsonb_array_elements(old_pays) loop
      if public.payment_key(old_pay) = public.payment_key(pay) then
        seen := true;
        exit;
      end if;
    end loop;
    if seen then
      -- The office voided this key. A stale resend is not a new payment.
      if exists (
        select 1 from jsonb_array_elements(old_pays) oldp
        where public.payment_key(oldp.value) = public.payment_key(pay)
          and public.payment_is_voided(oldp.value)
      ) then
        skipped_tombstone := true;
      end if;
    else
      if exists (
        select 1 from public.invoice_payment_tombstones t
        where t.org_id = p_org_id and t.invoice_id = p_id and t.payment_key = public.payment_key(pay)
      ) then
        skipped_tombstone := true;
        continue;
      end if;
      next_pays := next_pays || jsonb_build_array(pay - 'voidedAt' - 'voidedBy' - 'voidReason');
    end if;
  end loop;

  if jsonb_array_length(next_pays) <= jsonb_array_length(old_pays) then
    -- A stale list that only resent a voided or deleted payment is not a new payment.
    -- Return the current row so the device can drop or mark the tombstoned payment.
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

create or replace function public.void_invoice_payment(
  p_org_id uuid,
  p_id text,
  p_payment_key text,
  p_reason text
)
returns table (id text, number integer, data jsonb, rev bigint, updated_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  old_row public.invoices%rowtype;
  pays jsonb;
  pay jsonb;
  next_pays jsonb := '[]'::jsonb;
  found_pay boolean := false;
  reason text := btrim(coalesce(p_reason, ''));
  stamp text;
  job_id text;
  paid numeric;
  total numeric;
  next_status text;
begin
  if coalesce(public.my_role(p_org_id), '') not in ('owner', 'admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if reason = '' or char_length(reason) > 200 then
    raise exception 'Enter a short reason.' using errcode = '22023';
  end if;
  if coalesce(p_payment_key, '') = '' then
    raise exception 'That payment is not on this invoice.' using errcode = '22023';
  end if;

  select * into old_row
  from public.invoices inv
  where inv.org_id = p_org_id and inv.id = p_id
  for update;

  if not found or old_row.deleted then
    raise exception 'Invoice not found.' using errcode = 'P0002';
  end if;

  pays := public.invoice_payments(old_row.data);
  stamp := to_char(timezone('utc', clock_timestamp()), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  for pay in select value from jsonb_array_elements(pays) loop
    if public.payment_key(pay) = p_payment_key then
      found_pay := true;
      if public.payment_is_card(pay) then
        raise exception 'Card payments are refunded in Stripe.' using errcode = '22023';
      end if;
      if public.payment_is_voided(pay) then
        -- Idempotent: a repeated void keeps the first reason and timestamp.
        next_pays := next_pays || jsonb_build_array(pay);
      else
        next_pays := next_pays || jsonb_build_array(pay || jsonb_build_object(
          'voidedAt', stamp,
          'voidedBy', auth.uid()::text,
          'voidReason', reason
        ));
      end if;
    else
      next_pays := next_pays || jsonb_build_array(pay);
    end if;
  end loop;

  if not found_pay then
    raise exception 'That payment is not on this invoice.' using errcode = '22023';
  end if;

  update public.invoices as inv
  set data = jsonb_set(
        jsonb_set(old_row.data, '{payments}', next_pays),
        '{updatedAt}', to_jsonb(stamp)
      ),
      updated_by = auth.uid()
  where inv.org_id = p_org_id and inv.id = p_id;

  select inv.data into old_row.data from public.invoices as inv where inv.org_id = p_org_id and inv.id = p_id;
  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid
  from jsonb_array_elements(public.active_invoice_payments(old_row.data)) p;
  total := coalesce((old_row.data ->> 'total')::numeric, 0);
  next_status := case
    when paid >= total - 0.005 and paid > 0 then 'paid'
    when paid > 0 then 'partial'
    else 'unpaid'
  end;
  job_id := old_row.data ->> 'jobId';
  if job_id is not null then
    if next_status = 'paid' then
      update public.jobs as job_row set data = jsonb_set(job_row.data, '{status}', '"paid"')
      where job_row.org_id = p_org_id and job_row.id = job_id and coalesce(job_row.data ->> 'status', '') <> 'paid';
    else
      update public.jobs as job_row set data = jsonb_set(job_row.data, '{status}', '"invoiced"')
      where job_row.org_id = p_org_id and job_row.id = job_id and coalesce(job_row.data ->> 'status', '') = 'paid';
    end if;
  end if;

  return query
    select inv.id, inv.number, inv.data, inv.rev, inv.updated_at
    from public.invoices as inv
    where inv.org_id = p_org_id and inv.id = p_id;
end
$$;

revoke all on function public.payment_is_voided(jsonb) from public, anon;
revoke all on function public.payment_is_card(jsonb) from public, anon;
revoke all on function public.active_invoice_payments(jsonb) from public, anon;
revoke all on function public.keep_voided_payments(jsonb, jsonb) from public, anon;
grant execute on function public.payment_is_voided(jsonb) to authenticated;
grant execute on function public.payment_is_card(jsonb) to authenticated;
grant execute on function public.active_invoice_payments(jsonb) to authenticated;
grant execute on function public.keep_voided_payments(jsonb, jsonb) to authenticated;

revoke all on function public.touch_invoice_payment_tombstones() from public, anon, authenticated;
revoke all on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) to authenticated;

revoke all on function public.void_invoice_payment(uuid, text, text, text) from public, anon;
grant execute on function public.void_invoice_payment(uuid, text, text, text) to authenticated;
