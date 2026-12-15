-- Service-only delivery claims. Never store recipients or message bodies.
create table public.owner_alerts (
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('signup', 'payment')),
  channel text not null check (channel in ('email', 'sms')),
  source_id text not null,
  claimed_at timestamptz not null default now(),
  outcome text not null default 'pending' check (outcome in ('pending','accepted','rejected','unknown')),
  primary key (org_id, kind, channel)
);
alter table public.owner_alerts enable row level security;
revoke all on public.owner_alerts from anon, authenticated;
grant select, insert, update on public.owner_alerts to service_role;
