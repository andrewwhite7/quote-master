-- A tech payment upload can arrive after the office recorded another payment.
-- The device merges both lists and sorts by payment time, so the tech's
-- payment is not always a suffix of the server list. The previous prefix
-- check refused that upload and held the tech payment.
--
-- Keep every payment already on the server, append only payments the server
-- does not have, and let normalize_invoice_payments sort the stored list.
-- Forward-only. Dev first. Not production.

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
      next_pays := next_pays || jsonb_build_array(pay);
    end if;
  end loop;

  if jsonb_array_length(next_pays) <= jsonb_array_length(old_pays) then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;

  next_data := old_row.data;
  next_data := jsonb_set(next_data, '{payments}', next_pays);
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

-- After normalize_invoice_payments sorts by time, an older tech payment can
-- sit in front of a payment the office already stored. Keep every old
-- payment, and require that the tech added at least one new one.
create or replace function public.guard_tech_invoice_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  old_pays jsonb := case when jsonb_typeof(old.data -> 'payments') = 'array' then old.data -> 'payments' else '[]'::jsonb end;
  new_pays jsonb := case when jsonb_typeof(new.data -> 'payments') = 'array' then new.data -> 'payments' else '[]'::jsonb end;
  old_pay jsonb;
  new_pay jsonb;
  found_pay boolean;
  added boolean := false;
begin
  if public.my_role(new.org_id) is distinct from 'tech' then
    return new;
  end if;
  if new.number is distinct from old.number
     or new.deleted is distinct from old.deleted
     or (new.data - 'payments' - 'payment' - 'status' - 'updatedAt')
        is distinct from (old.data - 'payments' - 'payment' - 'status' - 'updatedAt') then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;

  for old_pay in select value from jsonb_array_elements(old_pays) loop
    found_pay := false;
    for new_pay in select value from jsonb_array_elements(new_pays) loop
      if public.payment_key(new_pay) = public.payment_key(old_pay) and new_pay = old_pay then
        found_pay := true;
        exit;
      end if;
    end loop;
    if not found_pay then
      raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
    end if;
  end loop;

  for new_pay in select value from jsonb_array_elements(new_pays) loop
    found_pay := false;
    for old_pay in select value from jsonb_array_elements(old_pays) loop
      if public.payment_key(old_pay) = public.payment_key(new_pay) then
        found_pay := true;
        exit;
      end if;
    end loop;
    if not found_pay then
      added := true;
    end if;
  end loop;

  if not added then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke all on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_record_invoice_payment(uuid, text, jsonb, bigint) to authenticated;
