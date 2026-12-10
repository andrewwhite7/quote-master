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
  -- When that subscription was created in Stripe. Used to ignore a late
  -- event for an older subscription after the company has a newer one.
  subscription_created    timestamptz,
  -- Stripe subscription status: incomplete, incomplete_expired, trialing,
  -- active, past_due, canceled, unpaid, paused. Null until the first checkout.
  status                  text,
  current_period_end      timestamptz,
  -- When status is trialing, the moment the free trial ends.
  trial_end               timestamptz,
  -- Set when status becomes past_due. The app allows access for 3 days after
  -- this instant, then locks the company. Cleared when the subscription is
  -- active, trialing, or ended.
  past_due_since          timestamptz,
  -- True when the customer canceled and access lasts until the period ends.
  cancel_at_period_end    boolean not null default false,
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
--
-- security definer: the billing insert runs as the function owner. An
-- authenticated signup can insert a company, but insert on company_billing
-- is revoked and there is no insert policy, so a normal trigger would fail
-- and roll back the new company. The body only inserts the new company's id
-- with column defaults (comped false). It is a trigger function, so it cannot
-- be called as a query. Authenticated still needs EXECUTE or the trigger
-- will not fire for them.
create function public.ensure_company_billing()
returns trigger
language plpgsql
security definer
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

revoke all on function public.ensure_company_billing() from public, anon;
grant execute on function public.ensure_company_billing() to authenticated, service_role, postgres;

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

-- revoke all drops TRUNCATE as well as insert, update, and delete.
-- Members may only read. The service role writes, and it bypasses RLS.
revoke all on public.company_billing from anon, authenticated;
grant select on public.company_billing to authenticated;

-- Webhook write. No status_event_at comparison: Stripe's event time is one
-- second, so a second event in that second must still be stored. The caller
-- passes the subscription it just read from Stripe. comped is left alone.
create function public.apply_company_billing(
  p_org uuid,
  p_customer text,
  p_subscription text,
  p_status text,
  p_period_end timestamptz,
  p_trial_end timestamptz,
  p_past_due_since timestamptz,
  p_had_subscription boolean,
  p_event_at timestamptz,
  p_cancel_at_period_end boolean,
  p_subscription_created timestamptz default null
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  existing public.company_billing%rowtype;
begin
  select * into existing from public.company_billing where org_id = p_org for update;
  if not found then
    insert into public.company_billing (
      org_id, stripe_customer_id, stripe_subscription_id, subscription_created, status,
      current_period_end, trial_end, past_due_since, had_subscription,
      status_event_at, cancel_at_period_end
    ) values (
      p_org, p_customer, p_subscription, p_subscription_created, p_status,
      p_period_end, p_trial_end, p_past_due_since, p_had_subscription,
      p_event_at, coalesce(p_cancel_at_period_end, false)
    );
    return 'updated';
  end if;

  -- A late or retried event for an older subscription must not cancel a
  -- company that has already started a newer one.
  if existing.stripe_subscription_id is not null
     and p_subscription is not null
     and existing.stripe_subscription_id is distinct from p_subscription
     and existing.status is distinct from 'canceled'
     and existing.status is distinct from 'incomplete_expired'
     and not (
       p_subscription_created is not null
       and existing.subscription_created is not null
       and p_subscription_created > existing.subscription_created
     )
  then
    raise log 'apply_company_billing skipped org % stored % incoming %', p_org, existing.stripe_subscription_id, p_subscription;
    return 'skipped';
  end if;

  update public.company_billing set
    stripe_customer_id = coalesce(p_customer, stripe_customer_id),
    stripe_subscription_id = p_subscription,
    subscription_created = case
      when p_subscription is distinct from existing.stripe_subscription_id then p_subscription_created
      else coalesce(p_subscription_created, subscription_created)
    end,
    status = p_status,
    current_period_end = p_period_end,
    trial_end = p_trial_end,
    past_due_since = p_past_due_since,
    had_subscription = had_subscription or p_had_subscription,
    status_event_at = p_event_at,
    cancel_at_period_end = coalesce(p_cancel_at_period_end, false)
  where org_id = p_org;
  return 'updated';
end
$$;

revoke all on function public.apply_company_billing(uuid, text, text, text, timestamptz, timestamptz, timestamptz, boolean, timestamptz, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_company_billing(uuid, text, text, text, timestamptz, timestamptz, timestamptz, boolean, timestamptz, boolean, timestamptz) to service_role, postgres;
