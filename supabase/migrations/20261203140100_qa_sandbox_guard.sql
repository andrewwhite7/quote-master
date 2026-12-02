-- A column revoke doesn't override the table-wide update grant, so guard the
-- flag with a trigger: only the server (service role) can set or clear it.
create function public.guard_qa_sandbox()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then new.qa_sandbox := false;
    else new.qa_sandbox := old.qa_sandbox;
    end if;
  end if;
  return new;
end
$$;
create trigger a_guard_qa_sandbox before insert or update on public.organizations
  for each row execute function public.guard_qa_sandbox();
