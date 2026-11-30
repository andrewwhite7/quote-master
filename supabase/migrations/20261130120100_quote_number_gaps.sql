-- If the company counter is ever set below a number already in use (e.g. an
-- owner lowers "Next quote number"), give the next free number instead of
-- colliding with an existing quote.
create or replace function public.assign_quote_number()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  next_n integer;
begin
  if tg_op = 'UPDATE' then
    new.number := old.number;
  else
    if exists (select 1 from public.quotes where org_id = new.org_id and id = new.id) then
      return new;
    end if;
    select next_quote_number into next_n from public.organizations where id = new.org_id for update;
    if new.number is null
       or exists (select 1 from public.quotes where org_id = new.org_id and number = new.number) then
      new.number := greatest(
        next_n,
        (select coalesce(max(number), 0) + 1 from public.quotes where org_id = new.org_id)
      );
    end if;
    update public.organizations set next_quote_number = greatest(next_n, new.number + 1) where id = new.org_id;
  end if;
  new.data := jsonb_set(new.data, '{number}', to_jsonb(new.number));
  return new;
end
$$;

-- Fixed search_path on every function (Supabase security advisor).
alter function public.touch_row() set search_path = public;
