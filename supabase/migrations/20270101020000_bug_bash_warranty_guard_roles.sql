-- Follow-up to 20270101010000. Tech warranty writes stay on RLS /
-- tech_upsert_warranty, and a soft-deleted row can keep the payload it
-- already had. Live owner/admin writes still need a start date, a named
-- part, and a positive term. Service-role deletes (auth.uid() is null)
-- stay allowed so admin cleanup is unchanged.

create or replace function public.guard_customer_write()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.deleted is distinct from old.deleted then
    -- Signed-in members: only owner/admin. No uid means the service role.
    if auth.uid() is not null
       and public.my_role(new.org_id) is distinct from 'owner'
       and public.my_role(new.org_id) is distinct from 'admin' then
      raise exception 'Only an owner or admin can delete or restore a customer.'
        using errcode = '42501';
    end if;
  end if;
  if not new.deleted and not public.customer_identity_ok(new.data) then
    raise exception 'Add a name, phone, or email.'
      using errcode = '23514';
  end if;
  return new;
end
$$;

create or replace function public.guard_warranty_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  problem text;
begin
  if new.deleted then
    return new;
  end if;
  -- Techs do not write warranties through the table. Leave that refusal to RLS.
  if public.my_role(new.org_id) = 'tech' then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.data -> 'startDate' is not distinct from old.data -> 'startDate'
     and new.data -> 'components' is not distinct from old.data -> 'components' then
    return new;
  end if;
  problem := public.warranty_record_problem(new.data);
  if problem is not null then
    raise exception '%', problem using errcode = '23514';
  end if;
  return new;
end
$$;
