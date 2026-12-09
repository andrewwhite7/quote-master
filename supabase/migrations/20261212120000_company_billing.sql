-- Company subscription billing.
--
-- One row per company. Members can read their own company's row. Only the
-- server (service role, which bypasses RLS) writes it. Comped companies are
-- never asked to subscribe.
--
-- This migration does not insert or update organization rows. The only
-- company data it writes is a billing row with comped = true for every
-- company that already exists, so nobody is locked out when the gate ships.
-- Companies created after this migration get a billing row from the trigger
-- with comped false (the column default).

create table public.company_billing (
  org_id                  uuid primary key references public.organizations(id) on delete cascade,
  stripe_customer_id      text,
  stripe_subscription_id  text,
  -- Stripe subscription status: incomplete, incomplete_expired, trialing,
  -- active, past_due, canceled, unpaid, paused. Null until the first checkout.
  status                  text,
  current_period_end      timestamptz,
  -- When status is trialing, the moment the free trial ends.
  trial_end               timestamptz,
  -- Set when status becomes past_due. The app allows access for 7 days after
  -- this instant, then locks the company. Cleared when the subscription is
  -- active, trialing, or ended.
  past_due_since          timestamptz,
  comped                  boolean not null default false,
  -- True once this company has ever had a subscription. A later checkout
  -- does not get another free trial.
  had_subscription        boolean not null default false,
  -- Stripe event created time of the last status write. Older deliveries are ignored.
  status_event_at         timestamptz,
  -- Open Checkout Session, so a second tap reuses it instead of starting another.
  checkout_session_id     text,
  updated_at              timestamptz not null default now()
);

-- Webhook lookups. Null customer/subscription ids stay allowed (many companies
-- have neither until they subscribe).
create unique index company_billing_stripe_customer_idx
  on public.company_billing (stripe_customer_id)
  where stripe_customer_id is not null;
create unique index company_billing_stripe_subscription_idx
  on public.company_billing (stripe_subscription_id)
  where stripe_subscription_id is not null;

create trigger touch before update on public.company_billing
  for each row execute function public.touch_row();

-- New companies start un-comped. Existing companies are backfilled below and
-- do not go through this trigger.
create function public.ensure_company_billing()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  insert into public.company_billing (org_id) values (new.id)
  on conflict (org_id) do nothing;
  return new;
end
$$;

create trigger company_billing_for_new_org
  after insert on public.organizations
  for each row execute function public.ensure_company_billing();

revoke all on function public.ensure_company_billing() from public, anon, authenticated;
grant execute on function public.ensure_company_billing() to service_role, postgres;

-- Every company that exists right now is comped. This does not insert
-- organization rows.
insert into public.company_billing (org_id, comped)
select id, true from public.organizations;

alter table public.company_billing enable row level security;

create policy "members read their company billing"
  on public.company_billing
  for select
  to authenticated
  using ((select public.my_role(org_id)) is not null);

-- No insert, update, or delete policy: authenticated and anon cannot write.
revoke all on public.company_billing from anon;
revoke insert, update, delete on public.company_billing from authenticated;
grant select on public.company_billing to authenticated;
