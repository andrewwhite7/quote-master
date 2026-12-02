-- Partial payments and deposits.
--
-- An invoice is paid once its payments add up to its total. A deposit is a
-- requested amount (part of the total, never extra), and each card or cash
-- payment is recorded on its own. `payment` (one payment, written by app
-- versions before this migration) keeps working as the "paid in full" marker.
--
-- - invoice_payments(): every payment on an invoice, including the old field
-- - merge_payments(): union of two copies, without duplicates or double count
-- - normalize_invoice_payments(): status, balance, and the old field stay right
-- - record_stripe_payment(): now records a partial card payment too

-- A stable key for a payment (old payments may have no id).
create function public.payment_key(p jsonb)
returns text language sql immutable
set search_path = public
as $$ select coalesce(p->>'id', 'stripe:' || (p->'stripe'->>'sessionId'), 'at:' || (p->>'at') || '|' || (p->>'method') || '|' || (p->>'amount')) $$;

-- Union of two payment lists. The first list wins if both have a payment with
-- the same key but different details (e.g. the aggregate `payment` field).
create function public.merge_payments(a jsonb, b jsonb)
returns jsonb language sql immutable
set search_path = public
as $$
  select coalesce(jsonb_agg(p order by p->>'at', payment_key(p)), '[]'::jsonb)
  from (
    select distinct on (k) value as p
    from (
      select 0 as src, value, payment_key(value) as k from jsonb_array_elements(coalesce(a, '[]'::jsonb))
      union all
      select 1 as src, value, payment_key(value) as k from jsonb_array_elements(coalesce(b, '[]'::jsonb))
    ) unioned
    order by k, src
  ) merged
$$;

-- Every payment on an invoice: the list plus the old single-payment field.
create function public.invoice_payments(d jsonb)
returns jsonb language sql immutable
set search_path = public
as $$
  select public.merge_payments(
    case when jsonb_typeof(d -> 'payments') = 'array' then d -> 'payments' else '[]'::jsonb end,
    case when jsonb_typeof(d -> 'payment') = 'object' then jsonb_build_array(d -> 'payment') else '[]'::jsonb end
  )
$$;

-- Existing invoices: give the old payment an id, and start the payments list.
update public.invoices
set data = jsonb_set(data, '{payment,id}', to_jsonb(id || '-p1'))
where jsonb_typeof(data -> 'payment') = 'object' and data -> 'payment' ->> 'id' is null;
update public.invoices
set data = jsonb_set(data, '{payments}', jsonb_build_array(data -> 'payment'))
where jsonb_typeof(data -> 'payment') = 'object' and jsonb_typeof(data -> 'payments') <> 'array';

-- The old "a payment can't be erased" trigger is replaced by a stronger one.
drop trigger if exists a_keep_payment on public.invoices;
drop function if exists public.keep_payment();

create function public.normalize_invoice_payments()
returns trigger language plpgsql
set search_path = public
as $$
declare
  pays jsonb;
  paid numeric;
  total numeric;
  last_p jsonb;
begin
  -- A device with an older copy can add payments, never remove them.
  pays := public.merge_payments(
    public.merge_payments(
      case when jsonb_typeof(new.data -> 'payments') = 'array' then new.data -> 'payments' else '[]'::jsonb end,
      case when jsonb_typeof(new.data -> 'payment') = 'object' then jsonb_build_array(new.data -> 'payment') else '[]'::jsonb end
    ),
    public.invoice_payments(old.data)
  );
  new.data := jsonb_set(new.data, '{payments}', pays);

  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(pays) p;
  total := coalesce((new.data ->> 'total')::numeric, 0);

  -- Never let two devices' separate records push an invoice over its total:
  -- the server's existing payments stand.
  if paid > total + 0.005 and jsonb_array_length(public.invoice_payments(old.data)) > 0 then
    pays := public.invoice_payments(old.data);
    new.data := jsonb_set(new.data, '{payments}', pays);
    select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(pays) p;
  end if;

  select p into last_p from jsonb_array_elements(pays) p order by p ->> 'at' desc, payment_key(p) desc limit 1;

  if paid >= total - 0.005 and paid > 0 then
    new.data := jsonb_set(new.data, '{status}', '"paid"');
    -- Legacy: one payment object for app versions before partial payments.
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

create trigger a_normalize_payments before update on public.invoices
  for each row execute function public.normalize_invoice_payments();

-- ---------------------------------------------------------------- Stripe
-- Now each completed Checkout Session adds one payment. Partial payments are
-- normal; paying more than the balance is flagged, not recorded.
create or replace function public.record_stripe_payment(
  p_event_id text, p_event_type text, p_org uuid, p_invoice text,
  p_amount numeric, p_paid_at timestamptz, p_session_id text, p_payment_intent text
) returns text
language plpgsql security definer
set search_path = public
as $$
declare
  inv record;
  pays jsonb;
  paid numeric;
  total numeric;
  payment jsonb;
  stripe jsonb := jsonb_build_object('sessionId', p_session_id, 'paymentIntentId', p_payment_intent, 'eventId', p_event_id);
  result text;
begin
  insert into public.stripe_events (id, type, org_id, invoice_id) values (p_event_id, p_event_type, p_org, p_invoice)
  on conflict (id) do nothing;
  if not found then return 'replay'; end if;

  select data, deleted into inv from public.invoices where org_id = p_org and id = p_invoice for update;
  if not found or inv.deleted then
    update public.stripe_events set outcome = 'missing' where id = p_event_id;
    return 'missing';
  end if;

  pays := public.invoice_payments(inv.data);
  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid from jsonb_array_elements(pays) p;
  total := coalesce((inv.data ->> 'total')::numeric, 0);

  -- The same Checkout Session only ever counts once.
  if exists (select 1 from jsonb_array_elements(pays) p where p -> 'stripe' ->> 'sessionId' = p_session_id) then
    update public.stripe_events set outcome = 'already' where id = p_event_id;
    return 'already';
  end if;

  if p_amount > 0 and paid + p_amount <= total + 0.005 then
    payment := jsonb_build_object(
      'id', 'stripe_' || p_session_id, 'method', 'card', 'amount', p_amount,
      'at', p_paid_at, 'by', 'stripe', 'stripe', stripe
    );
    pays := public.merge_payments(pays, jsonb_build_array(payment));
    paid := paid + p_amount;
    result := case when paid >= total - 0.005 then 'paid' else 'partial' end;
    update public.invoices set data = data
      || jsonb_build_object('payments', pays, 'status', result, 'stripe', stripe)
      || case when result = 'paid' then jsonb_build_object('payment', payment || jsonb_build_object('amount', paid)) else '{}'::jsonb end
    where org_id = p_org and id = p_invoice;
    if result = 'partial' then
      update public.invoices set data = data - 'payment' where org_id = p_org and id = p_invoice;
      update public.jobs set data = jsonb_set(data, '{status}', '"invoiced"')
      where org_id = p_org and id = inv.data ->> 'jobId' and coalesce(data ->> 'status', '') not in ('paid', 'cancelled');
    else
      update public.jobs set data = jsonb_set(data, '{status}', '"paid"')
      where org_id = p_org and id = inv.data ->> 'jobId' and coalesce(data ->> 'status', '') <> 'paid';
    end if;
  else
    -- Already paid in full (recorded by hand or by another Checkout Session).
    update public.invoices set data = jsonb_set(data, '{stripeDuplicates}',
      coalesce(data -> 'stripeDuplicates', '[]'::jsonb)
        || jsonb_build_array(stripe || jsonb_build_object('amount', p_amount, 'at', p_paid_at)))
    where org_id = p_org and id = p_invoice;
    result := 'duplicate';
  end if;

  update public.stripe_events set outcome = result where id = p_event_id;
  return result;
end
$$;
revoke execute on function public.record_stripe_payment(text, text, uuid, text, numeric, timestamptz, text, text) from public, anon, authenticated;