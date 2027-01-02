-- Refuse voiding a card/Stripe payment on a direct invoice write (#641).
--
-- void_invoice_payment already refuses card payments. The office app saves
-- invoices by upsert, and normalize_invoice_payments did not apply that rule.
-- An explicit card void is rejected. A stale save that omits a live card
-- payment puts that payment back. Card refunds stay in Stripe.
-- Manual voids and Stripe payment recording stay allowed.
--
-- Forward-only. Dev first. Not production. RLS stays enabled.
-- Do not apply this from the coding agent.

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
  old_pay jsonb;
  new_pay jsonb;
  found_pay boolean;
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

  -- A live card/Stripe payment cannot be newly voided. A stale save that
  -- simply omits it puts the stored payment back, so the office outbox is
  -- not stuck retrying. Already-voided card rows stay as they are.
  for old_pay in select value from jsonb_array_elements(public.invoice_payments(old.data)) loop
    if public.payment_is_card(old_pay) and not public.payment_is_voided(old_pay) then
      found_pay := false;
      for new_pay in select value from jsonb_array_elements(pays) loop
        if public.payment_key(new_pay) = public.payment_key(old_pay) then
          found_pay := true;
          if public.payment_is_voided(new_pay) then
            raise exception 'Card payments are refunded in Stripe.' using errcode = '22023';
          end if;
          exit;
        end if;
      end loop;
      if not found_pay then
        pays := pays || jsonb_build_array(old_pay);
      end if;
    end if;
  end loop;
  pays := coalesce((
    select jsonb_agg(p order by p ->> 'at', public.payment_key(p))
    from jsonb_array_elements(pays) p
  ), '[]'::jsonb);
  new.data := jsonb_set(new.data, '{payments}', pays);
  select coalesce(sum((p ->> 'amount')::numeric), 0) into paid
  from jsonb_array_elements(pays) p
  where not public.payment_is_voided(p);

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
