-- Card payments through Stripe Checkout (test mode first; live is a key swap).
--
-- - invoice_links: the customer's pay link, /pay/<token>. No account needed.
-- - stripe_events: every Stripe event we've acted on, so a retried or
--   re-delivered event is never processed twice.
-- - record_stripe_payment(): marks the invoice and its job Paid in one locked
--   step. Only the server (secret key) can call it.

create table public.invoice_links (
  token       text primary key,
  org_id      uuid not null references public.organizations(id) on delete cascade,
  invoice_id  text not null,
  created_by  uuid references auth.users(id) on delete set null,
  revoked     boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (org_id, invoice_id)
);

create table public.stripe_events (
  id          text primary key,           -- Stripe event id (evt_...)
  type        text not null,
  org_id      uuid references public.organizations(id) on delete cascade,
  invoice_id  text,
  outcome     text not null default 'pending',
  received_at timestamptz not null default now()
);

alter table public.invoice_links enable row level security;
alter table public.stripe_events enable row level security;
create policy "members read their pay links" on public.invoice_links
  for select to authenticated using (public.my_role(org_id) is not null);
-- stripe_events: server only (no policies = no access for app users).
revoke all on public.invoice_links, public.stripe_events from anon;
revoke insert, update, delete on public.invoice_links, public.stripe_events from authenticated;

-- Returns what happened:
--   'paid'      invoice marked Paid by card, job marked Paid
--   'replay'    this event was already processed; nothing changed
--   'already'   this Checkout Session already paid this invoice; nothing changed
--   'duplicate' invoice was already Paid another way; flagged, no second payment
--   'missing'   invoice not found or deleted; nothing changed
create function public.record_stripe_payment(
  p_event_id text, p_event_type text, p_org uuid, p_invoice text,
  p_amount numeric, p_paid_at timestamptz, p_session_id text, p_payment_intent text
) returns text
language plpgsql security definer
set search_path = public
as $$
declare
  inv record;
  stripe jsonb := jsonb_build_object('sessionId', p_session_id, 'paymentIntentId', p_payment_intent, 'eventId', p_event_id);
begin
  insert into public.stripe_events (id, type, org_id, invoice_id) values (p_event_id, p_event_type, p_org, p_invoice)
  on conflict (id) do nothing;
  if not found then return 'replay'; end if;

  select data, deleted into inv from public.invoices where org_id = p_org and id = p_invoice for update;
  if not found or inv.deleted then
    update public.stripe_events set outcome = 'missing' where id = p_event_id;
    return 'missing';
  end if;

  if jsonb_typeof(inv.data -> 'payment') = 'object' then
    if inv.data -> 'payment' -> 'stripe' ->> 'sessionId' = p_session_id then
      update public.stripe_events set outcome = 'already' where id = p_event_id;
      return 'already';
    end if;
    -- Paid already (recorded by hand, or another Checkout Session). Keep the
    -- first payment; flag this one so someone can refund it in Stripe.
    update public.invoices set data = jsonb_set(data, '{stripeDuplicates}',
      coalesce(data -> 'stripeDuplicates', '[]'::jsonb)
        || jsonb_build_array(stripe || jsonb_build_object('amount', p_amount, 'at', p_paid_at)))
    where org_id = p_org and id = p_invoice;
    update public.stripe_events set outcome = 'duplicate' where id = p_event_id;
    return 'duplicate';
  end if;

  update public.invoices set data = data
    || jsonb_build_object(
      'status', 'paid',
      'stripe', stripe,
      'payment', jsonb_build_object('method', 'card', 'amount', p_amount, 'at', p_paid_at, 'by', 'stripe', 'stripe', stripe))
  where org_id = p_org and id = p_invoice;

  update public.jobs set data = jsonb_set(data, '{status}', '"paid"')
  where org_id = p_org and id = inv.data ->> 'jobId' and coalesce(data ->> 'status', '') <> 'paid';

  update public.stripe_events set outcome = 'paid' where id = p_event_id;
  return 'paid';
end
$$;
revoke execute on function public.record_stripe_payment(text, text, uuid, text, numeric, timestamptz, text, text) from public, anon, authenticated;

-- Pending Checkout Session for an invoice (so a new Pay tap can expire the
-- old one instead of leaving two open). Server-written only.
alter table public.invoices add column checkout_session_id text;
