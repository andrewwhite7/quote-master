-- A Tap to Pay status poll and the later payment_intent.succeeded webhook can
-- both try to record the same PaymentIntent. If the invoice was already paid,
-- the first call stores the intent in stripeDuplicates. The second call must
-- treat that as already handled, not append a second duplicate or notify again.
-- Do not apply this migration to a shared environment from a bot.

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

  -- The same Checkout Session or PaymentIntent only ever counts once.
  if exists (select 1 from jsonb_array_elements(pays) p where p -> 'stripe' ->> 'sessionId' = p_session_id) then
    update public.stripe_events set outcome = 'already' where id = p_event_id;
    return 'already';
  end if;

  -- Already flagged as an extra payment on a paid invoice.
  if exists (
    select 1 from jsonb_array_elements(coalesce(inv.data -> 'stripeDuplicates', '[]'::jsonb)) d
    where d ->> 'sessionId' = p_session_id
  ) then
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
