-- Stripe Terminal / Tap to Pay on iPhone.
--
-- - organizations.stripe_terminal_location_id: the Terminal Location on the
--   shop's connected account (or the legacy platform account). Server-written.
-- - invoices.terminal_payment_intent_id: the open card-present PaymentIntent,
--   so a second tap cannot start a second charge.
-- App users cannot write the location column (same guard as the other stripe_*
-- columns). Do not apply this migration to a shared environment from a bot.

alter table public.organizations
  add column if not exists stripe_terminal_location_id text;

alter table public.invoices
  add column if not exists terminal_payment_intent_id text;

create or replace function public.guard_stripe_connect()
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
      new.stripe_terminal_location_id := null;
    else
      new.stripe_account_id := old.stripe_account_id;
      new.stripe_charges_enabled := old.stripe_charges_enabled;
      new.stripe_payouts_enabled := old.stripe_payouts_enabled;
      new.stripe_details_submitted := old.stripe_details_submitted;
      new.stripe_onboarding_complete := old.stripe_onboarding_complete;
      new.stripe_livemode := old.stripe_livemode;
      new.stripe_connected_at := old.stripe_connected_at;
      new.stripe_use_platform_account := old.stripe_use_platform_account;
      new.stripe_terminal_location_id := old.stripe_terminal_location_id;
    end if;
  end if;
  return new;
end
$$;
