-- Company trade: garage-door shops keep today's tools; other trades do not.
--
-- The company table is public.organizations (there is no public.companies).
-- Column organizations.trade is text, not a Postgres enum, so a later trade
-- can be added by widening the check. Values today: garage_doors, other.
--
-- Existing companies, including True Safe, backfill to garage_doors so nothing
-- changes for current shops. New rows default to garage_doors.
--
-- RLS: members still read their company. Owners and admins still edit company
-- rows. A trigger lets only the owner (or the server) change trade.
-- Switching trade never deletes catalog, templates, or quotes.
--
-- Safe to re-run: IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF EXISTS.

alter table public.organizations
  add column if not exists trade text;

update public.organizations
set trade = 'garage_doors'
where trade is null or btrim(trade) = '';

alter table public.organizations
  alter column trade set default 'garage_doors';

alter table public.organizations
  alter column trade set not null;

create or replace function public.is_known_trade(value text)
returns boolean
language sql
immutable
as $$
  select value in ('garage_doors', 'other')
$$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'organizations_trade_known'
      and conrelid = 'public.organizations'::regclass
  ) then
    alter table public.organizations
      add constraint organizations_trade_known check (public.is_known_trade(trade));
  end if;
end
$$;

comment on column public.organizations.trade is
  'Company trade. garage_doors keeps spring calculator and garage starter data. other hides those features. Extensible text, not an enum.';

-- Members already read organizations. Owners/admins already update them.
-- Trade changes are owner-only; admins and techs cannot flip it.
create or replace function public.guard_org_trade()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.trade is null or btrim(new.trade) = '' then
      new.trade := 'garage_doors';
    end if;
    if not public.is_known_trade(new.trade) then
      raise exception 'unknown trade';
    end if;
    -- App users cannot insert companies (no insert policy). If a grant ever
    -- appears, authenticated inserts still start as garage_doors.
    if current_user in ('authenticated', 'anon') then
      new.trade := 'garage_doors';
    end if;
    return new;
  end if;

  if new.trade is not distinct from old.trade then
    return new;
  end if;

  if not public.is_known_trade(new.trade) then
    raise exception 'unknown trade';
  end if;

  if current_user in ('authenticated', 'anon') then
    if public.my_role(new.id) is distinct from 'owner' then
      raise exception 'only the owner can change the company trade';
    end if;
  end if;
  return new;
end
$$;

drop trigger if exists a_guard_org_trade on public.organizations;
create trigger a_guard_org_trade
  before insert or update on public.organizations
  for each row execute function public.guard_org_trade();

-- bootstrap_org gains an optional trade. The 6-argument call still works
-- because p_trade defaults to garage_doors.
drop function if exists public.bootstrap_org_with_welcome(uuid, text, text, jsonb, jsonb, jsonb, text);
drop function if exists public.bootstrap_org_with_welcome(uuid, text, text, jsonb, jsonb, jsonb);
drop function if exists public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb, text);
drop function if exists public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb);

create function public.bootstrap_org(
  p_user      uuid,
  p_email     text,
  p_name      text,
  p_settings  jsonb,
  p_catalog   jsonb default '[]'::jsonb,
  p_templates jsonb default '[]'::jsonb,
  p_trade     text default 'garage_doors'
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_name   text := btrim(coalesce(p_name, ''));
  v_org    uuid;
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_trade  text := lower(btrim(coalesce(p_trade, 'garage_doors')));
begin
  if p_user is null then raise exception 'user required'; end if;
  if char_length(v_name) < 1 or char_length(v_name) > 80 then raise exception 'company name must be 1 to 80 characters'; end if;
  if char_length(v_email) > 254 then raise exception 'email too long'; end if;
  if jsonb_typeof(coalesce(p_settings, '{}'::jsonb)) <> 'object' then raise exception 'settings must be an object'; end if;
  if jsonb_typeof(coalesce(p_catalog, '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p_templates, '[]'::jsonb)) <> 'array' then
    raise exception 'catalog and templates must be arrays';
  end if;
  if jsonb_array_length(coalesce(p_catalog, '[]'::jsonb)) > 300 or jsonb_array_length(coalesce(p_templates, '[]'::jsonb)) > 50 then
    raise exception 'starter data too large';
  end if;
  if v_trade = '' then v_trade := 'garage_doors'; end if;
  if not public.is_known_trade(v_trade) then raise exception 'unknown trade'; end if;

  perform pg_advisory_xact_lock(hashtextextended('bootstrap_org:' || p_user::text, 0));

  select m.org_id into v_org
  from public.members m
  where m.user_id = p_user and m.active
  order by m.created_at
  limit 1;
  if v_org is not null then
    return jsonb_build_object('org_id', v_org, 'created', false);
  end if;

  if not exists (select 1 from auth.users where id = p_user) then raise exception 'unknown user'; end if;

  insert into public.organizations (name, settings, trade)
  values (
    v_name,
    coalesce(p_settings, '{}'::jsonb)
      || jsonb_build_object('businessName', v_name, 'onboardedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'onboarding', jsonb_build_object('step', 1)),
    v_trade
  )
  returning id into v_org;

  insert into public.members (org_id, user_id, role, email, active)
  values (v_org, p_user, 'owner', v_email, true);

  insert into public.catalog_items (org_id, id, data, position)
  select v_org, e.item ->> 'id', e.item, (e.ord - 1)::integer
  from jsonb_array_elements(coalesce(p_catalog, '[]'::jsonb)) with ordinality as e(item, ord)
  where e.item ->> 'id' is not null;

  insert into public.templates (org_id, id, data, position)
  select v_org, e.item ->> 'id', e.item, (e.ord - 1)::integer
  from jsonb_array_elements(coalesce(p_templates, '[]'::jsonb)) with ordinality as e(item, ord)
  where e.item ->> 'id' is not null;

  return jsonb_build_object('org_id', v_org, 'created', true);
end
$$;

revoke all on function public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb, text) to service_role;

create function public.bootstrap_org_with_welcome(
  p_user uuid, p_email text, p_name text, p_settings jsonb, p_catalog jsonb, p_templates jsonb,
  p_trade text default 'garage_doors'
) returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  result jsonb;
begin
  result := public.bootstrap_org(p_user, p_email, p_name, p_settings, p_catalog, p_templates, p_trade);
  if (result->>'created')::boolean then
    insert into public.owner_welcomes(org_id, owner_id)
    values ((result->>'org_id')::uuid, p_user);
  end if;
  return result;
end
$$;

revoke all on function public.bootstrap_org_with_welcome(uuid, text, text, jsonb, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.bootstrap_org_with_welcome(uuid, text, text, jsonb, jsonb, jsonb, text) to service_role;
