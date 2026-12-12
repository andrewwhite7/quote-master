-- Stripe Connect Express: every company takes invoice card payments into its
-- own Stripe account (direct charges on the connected account).
--
-- - stripe_* columns on organizations are written by the server only. The
--   "owners and admins edit company" policy lets owners update any column, so
--   a trigger (same idea as guard_qa_sandbox) puts them back for app users.
-- - stripe_use_platform_account is the explicit legacy flag: the existing True
--   Safe company keeps charging through the platform Stripe account until it
--   connects its own. Set here by migration only; defaults false.
-- - record_stripe_payment() is NOT changed.

alter table public.organizations
  add column stripe_account_id text,
  add column stripe_charges_enabled boolean not null default false,
  add column stripe_payouts_enabled boolean not null default false,
  add column stripe_details_submitted boolean not null default false,
  add column stripe_onboarding_complete boolean not null default false,
  add column stripe_livemode boolean,
  add column stripe_connected_at timestamptz,
  add column stripe_use_platform_account boolean not null default false;

-- One Stripe account cannot belong to two companies.
create unique index organizations_stripe_account_id_key
  on public.organizations (stripe_account_id) where stripe_account_id is not null;

create function public.guard_stripe_connect()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.stripe_account_id := null;
      new.stripe_charges_enabled := false;
      new.stripe_payouts_enabled := false;
      new.stripe_details_submitted := false;
      new.stripe_onboarding_complete := false;
      new.stripe_livemode := null;
      new.stripe_connected_at := null;
      new.stripe_use_platform_account := false;
    else
      new.stripe_account_id := old.stripe_account_id;
      new.stripe_charges_enabled := old.stripe_charges_enabled;
      new.stripe_payouts_enabled := old.stripe_payouts_enabled;
      new.stripe_details_submitted := old.stripe_details_submitted;
      new.stripe_onboarding_complete := old.stripe_onboarding_complete;
      new.stripe_livemode := old.stripe_livemode;
      new.stripe_connected_at := old.stripe_connected_at;
      new.stripe_use_platform_account := old.stripe_use_platform_account;
    end if;
  end if;
  return new;
end
$$;
create trigger a_guard_stripe_connect before insert or update on public.organizations
  for each row execute function public.guard_stripe_connect();

-- Existing True Safe company only (no-op where that company doesn't exist).
update public.organizations set stripe_use_platform_account = true
where id = '71ff3f4e-dd7f-4902-bcfa-72bc55c94b97';
