-- Techs can pick up an unassigned job only when an owner or admin turns it on.
-- The switch defaults to off. Claiming is one locked update in that company:
-- a second tech finds the assignee already set and is refused. No anon access.

alter table public.organizations
  add column tech_claim_enabled boolean not null default false;

comment on column public.organizations.tech_claim_enabled is
  'When true, a tech may claim an unassigned job. Default false. Only an owner or admin can change it.';

-- A column revoke does not beat a table-wide update grant, so the trigger is
-- what stops a tech (or anyone who is not an owner or admin) from flipping it.
-- The setter below is security definer, so it runs as the migration owner and
-- this trigger lets that through after the function has checked the role.
create function public.guard_tech_claim_enabled()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if current_user in ('authenticated', 'anon') then
      new.tech_claim_enabled := false;
    end if;
    return new;
  end if;
  if new.tech_claim_enabled is not distinct from old.tech_claim_enabled then
    return new;
  end if;
  if current_user in ('authenticated', 'anon')
     and public.my_role(new.id) is distinct from 'owner'
     and public.my_role(new.id) is distinct from 'admin' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return new;
end
$$;

create trigger a_guard_tech_claim
  before insert or update on public.organizations
  for each row execute function public.guard_tech_claim_enabled();

revoke all on function public.guard_tech_claim_enabled() from public, anon;
grant execute on function public.guard_tech_claim_enabled() to authenticated;

create function public.set_tech_claim_enabled(p_org_id uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_enabled is null
     or (public.my_role(p_org_id) is distinct from 'owner'
         and public.my_role(p_org_id) is distinct from 'admin') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.organizations
    set tech_claim_enabled = p_enabled
    where id = p_org_id;
  if not found then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return p_enabled;
end
$$;

revoke all on function public.set_tech_claim_enabled(uuid, boolean) from public, anon;
grant execute on function public.set_tech_claim_enabled(uuid, boolean) to authenticated;

-- Open, unassigned jobs for the claim list. scheduled_date is the stored day.
create index jobs_open_unassigned_idx
  on public.jobs (org_id, scheduled_date)
  where deleted = false and btrim(coalesce(data ->> 'assigneeId', '')) = '';

-- Empty when the switch is off. Refuses any other company (my_role is null).
create function public.list_open_jobs(p_org_id uuid)
returns table (id text, data jsonb)
language plpgsql
security definer
stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.organizations o
    where o.id = p_org_id and o.tech_claim_enabled
  ) then
    return;
  end if;
  return query
    select j.id, public.job_without_money(j.data)
    from public.jobs j
    where j.org_id = p_org_id
      and j.deleted = false
      and btrim(coalesce(j.data ->> 'assigneeId', '')) = ''
      and coalesce(j.data ->> 'status', '') not in ('completed', 'invoiced', 'paid', 'cancelled')
    order by
      case when coalesce(j.scheduled_date, '') = '' then 1 else 0 end,
      coalesce(j.scheduled_date, ''),
      j.id
    limit 200;
end
$$;

revoke all on function public.list_open_jobs(uuid) from public, anon;
grant execute on function public.list_open_jobs(uuid) to authenticated;

-- One locked update. The WHERE clause is the race guard: the loser matches
-- zero rows and is told someone else already grabbed the job. The company id
-- is part of the row lock, so a job in another company cannot be claimed.
create function public.claim_open_job(p_org_id uuid, p_job_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_n integer;
  v_row public.jobs%rowtype;
begin
  if v_user is null or public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_job_id is null or length(btrim(p_job_id)) = 0 or length(p_job_id) > 64 then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.organizations o
    where o.id = p_org_id and o.tech_claim_enabled
  ) then
    raise exception 'claiming is off' using errcode = '42501';
  end if;

  select m.display_name into v_name
  from public.members m
  where m.org_id = p_org_id and m.user_id = v_user and m.active;

  select j.* into v_row
  from public.jobs j
  where j.org_id = p_org_id and j.id = p_job_id
  for update;

  if not found or v_row.deleted then
    raise exception 'not found' using errcode = 'P0002';
  end if;

  update public.jobs j
  set data = jsonb_set(
        jsonb_set(j.data, '{assigneeId}', to_jsonb(v_user::text), true),
        '{assigneeName}', to_jsonb(btrim(coalesce(v_name, ''))), true)
  where j.org_id = p_org_id
    and j.id = p_job_id
    and j.deleted = false
    and btrim(coalesce(j.data ->> 'assigneeId', '')) = ''
    and coalesce(j.data ->> 'status', '') not in ('completed', 'invoiced', 'paid', 'cancelled');

  get diagnostics v_n = row_count;
  if v_n = 1 then
    return public.job_without_money(
      (select j.data from public.jobs j where j.org_id = p_org_id and j.id = p_job_id)
    );
  end if;

  -- A retry by the tech who already has it is the same claim, not a loss.
  if btrim(coalesce(v_row.data ->> 'assigneeId', '')) = v_user::text then
    return public.job_without_money(v_row.data);
  end if;
  if btrim(coalesce(v_row.data ->> 'assigneeId', '')) <> '' then
    raise exception 'Someone already grabbed this job' using errcode = 'P0001';
  end if;
  raise exception 'not open' using errcode = 'P0002';
end
$$;

revoke all on function public.claim_open_job(uuid, text) from public, anon;
grant execute on function public.claim_open_job(uuid, text) to authenticated;

-- A claimed job is its own alert. Signup and payment stay one per company.
alter table public.owner_alerts drop constraint owner_alerts_kind_check;
alter table public.owner_alerts add constraint owner_alerts_kind_check
  check (kind in ('signup', 'payment', 'job_claim'));

alter table public.owner_alerts drop constraint owner_alerts_pkey;
alter table public.owner_alerts
  add constraint owner_alerts_pkey primary key (org_id, kind, channel, source_id);

create unique index owner_alerts_one_signup_or_payment
  on public.owner_alerts (org_id, kind, channel)
  where kind in ('signup', 'payment');
