-- Techs may record a payment on an invoice for a job they can open.
-- They may not change the money on that invoice. Forward-only. Dev first. Not production.
-- Runs after a_normalize_payments so the stored payments are the merged list.

create or replace function public.guard_tech_invoice_payment()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  old_pays jsonb := case when jsonb_typeof(old.data -> 'payments') = 'array' then old.data -> 'payments' else '[]'::jsonb end;
  new_pays jsonb := case when jsonb_typeof(new.data -> 'payments') = 'array' then new.data -> 'payments' else '[]'::jsonb end;
  i integer;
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
  if jsonb_array_length(new_pays) <= jsonb_array_length(old_pays) then
    raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
  end if;
  for i in 0 .. jsonb_array_length(old_pays) - 1 loop
    if new_pays -> i is distinct from old_pays -> i then
      raise exception 'Techs can only record a payment on this invoice.' using errcode = '42501';
    end if;
  end loop;
  return new;
end
$$;

drop trigger if exists b_guard_tech_invoice_payment on public.invoices;
create trigger b_guard_tech_invoice_payment
  before update on public.invoices
  for each row execute function public.guard_tech_invoice_payment();
