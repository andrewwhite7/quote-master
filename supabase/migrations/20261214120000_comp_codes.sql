-- A local trial survives Stripe webhook updates without changing subscription history.
alter table public.company_billing add column comp_trial_end timestamptz;

create function public.start_comp_trial() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.comp_trial_end := clock_timestamp() + interval '336 hours';
  return new;
end;
$$;

create trigger start_comp_trial before update on public.company_billing
for each row when (old.comped and not new.comped)
execute function public.start_comp_trial();

-- Keep the original org UUID even if that company is deleted.
create table public.comp_codes (
  code text not null default replace(gen_random_uuid()::text, '-', '')
    check (length(code) between 10 and 128 and code = btrim(code)),
  note text not null check (btrim(note) <> ''),
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  redeemed_count smallint not null default 0 check (redeemed_count in (0, 1)),
  redeemed_org_id uuid,
  check ((redeemed_count = 1) = (redeemed_org_id is not null))
);
create unique index comp_codes_unique on public.comp_codes (lower(code));

create table public.comp_attempts (
  org_id uuid not null,
  user_id uuid not null,
  attempted_at timestamptz not null default clock_timestamp()
);
create index comp_attempts_time on public.comp_attempts (attempted_at);
create index comp_attempts_org on public.comp_attempts (org_id);
create index comp_attempts_user on public.comp_attempts (user_id);
alter table public.comp_codes enable row level security;
alter table public.comp_attempts enable row level security;
revoke all on public.comp_codes, public.comp_attempts from public, anon, authenticated, service_role;
grant select, insert on public.comp_codes to service_role;

-- Only the server may call this after checking owner/admin membership.
create function public.redeem_comp_code(p_org uuid, p_user uuid, p_code text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  cutoff timestamptz;
  covered boolean;
begin
  -- Serialize both limits in a consistent order across server instances.
  perform pg_advisory_xact_lock(hashtextextended('comp-user:' || p_user, 0));
  select comped into strict covered from public.company_billing where org_id = p_org for update;
  cutoff := clock_timestamp() - interval '15 minutes';
  delete from public.comp_attempts where attempted_at <= cutoff;
  if (select count(*) from public.comp_attempts where user_id = p_user) >= 5
    or (select count(*) from public.comp_attempts where org_id = p_org) >= 5 then
    return 'limited';
  end if;
  insert into public.comp_attempts (org_id, user_id) values (p_org, p_user);
  if covered then return 'invalid'; end if;

  -- PostgreSQL rechecks the predicate after waiting for any competing update.
  update public.comp_codes set redeemed_count = 1, redeemed_org_id = p_org
  where lower(code) = lower(p_code) and redeemed_count = 0
    and (expires_at is null or expires_at > clock_timestamp());
  if not found then return 'invalid'; end if;

  update public.company_billing set comped = true where org_id = p_org;
  return 'redeemed';
end;
$$;
revoke all on function public.redeem_comp_code(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.redeem_comp_code(uuid, uuid, text) to service_role;
