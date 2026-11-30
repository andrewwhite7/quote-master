-- Quote Master: companies, team members, and the synced data (quotes,
-- pricebook items, templates).
--
-- Security model
-- - Every row belongs to an organization (the company).
-- - Row Level Security: you can only see rows of a company you're an active
--   member of. Nothing is readable by the public/anon key.
-- - Owners and admins change the pricebook, templates and company settings.
--   Every member (including techs) can create and edit quotes.
-- - Team changes (inviting, roles, deactivating) go through server routes that
--   check the caller's role, so members can't promote themselves.
-- - Nothing is hard-deleted by the app: rows get deleted = true, which lets
--   other devices learn about the deletion when they sync.

-- ---------------------------------------------------------------- companies
create table public.organizations (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  -- Business details shown on quotes (name, phone, terms, ...). Shape is the
  -- app's Settings type, minus device-only preferences.
  settings          jsonb not null default '{}'::jsonb,
  next_quote_number integer not null default 1001,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- ---------------------------------------------------------------- team
create type public.member_role as enum ('owner', 'admin', 'tech');

create table public.members (
  org_id       uuid not null references public.organizations(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         public.member_role not null default 'tech',
  email        text not null,
  display_name text not null default '',
  phone        text not null default '',
  bio          text not null default '',
  active       boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index members_user_id_idx on public.members (user_id);

-- The caller's role in a company, or null if they aren't an active member.
-- security definer so policies on members don't recurse into themselves.
create function public.my_role(org uuid)
returns public.member_role
language sql stable security definer
set search_path = public
as $$
  select role from public.members
  where org_id = org and user_id = auth.uid() and active
$$;

-- ---------------------------------------------------------------- synced data
-- Each table stores the app's own object in `data`, keyed by the id the app
-- generated (so quotes can be created offline and uploaded later).

create table public.quotes (
  org_id        uuid not null references public.organizations(id) on delete cascade,
  id            text not null,
  number        integer,
  data          jsonb not null,
  status        text generated always as (data ->> 'status') stored,
  customer_name text generated always as (data -> 'customer' ->> 'name') stored,
  deleted       boolean not null default false,
  created_by    uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by    uuid default auth.uid() references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (org_id, id),
  unique (org_id, number)
);
create index quotes_sync_idx on public.quotes (org_id, updated_at);

create table public.catalog_items (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  id         text not null,
  data       jsonb not null,
  position   integer not null default 0,
  deleted    boolean not null default false,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index catalog_items_sync_idx on public.catalog_items (org_id, updated_at);

create table public.templates (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  id         text not null,
  data       jsonb not null,
  position   integer not null default 0,
  deleted    boolean not null default false,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index templates_sync_idx on public.templates (org_id, updated_at);

-- ---------------------------------------------------------------- triggers
-- updated_at is always the server's clock, so devices with wrong clocks can't
-- break syncing.
create function public.touch_row()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('quotes', 'catalog_items', 'templates') then
    new.updated_by := auth.uid();
  end if;
  return new;
end
$$;

create trigger touch before update on public.organizations for each row execute function public.touch_row();
create trigger touch before update on public.members       for each row execute function public.touch_row();
create trigger touch before update on public.quotes        for each row execute function public.touch_row();
create trigger touch before update on public.catalog_items for each row execute function public.touch_row();
create trigger touch before update on public.templates     for each row execute function public.touch_row();

-- Quote numbers. A device proposes a number (it may be offline); the server
-- keeps it if it's free, otherwise gives the next one. Once a quote has a
-- number it never changes. The company counter only moves forward.
create function public.assign_quote_number()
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
    -- An upsert of an existing quote fires this INSERT trigger first; leave it
    -- to the UPDATE path so the counter isn't consumed.
    if exists (select 1 from public.quotes where org_id = new.org_id and id = new.id) then
      return new;
    end if;
    select next_quote_number into next_n from public.organizations where id = new.org_id for update;
    if new.number is null
       or exists (select 1 from public.quotes where org_id = new.org_id and number = new.number) then
      new.number := next_n;
    end if;
    update public.organizations set next_quote_number = greatest(next_n, new.number + 1) where id = new.org_id;
  end if;
  new.data := jsonb_set(new.data, '{number}', to_jsonb(new.number));
  return new;
end
$$;

create trigger assign_number before insert or update on public.quotes
  for each row execute function public.assign_quote_number();

-- ---------------------------------------------------------------- row level security
alter table public.organizations enable row level security;
alter table public.members       enable row level security;
alter table public.quotes        enable row level security;
alter table public.catalog_items enable row level security;
alter table public.templates     enable row level security;

-- Companies: members read; owners/admins edit. Created only by the server.
create policy "members read their company" on public.organizations
  for select to authenticated using (public.my_role(id) is not null);
create policy "owners and admins edit company" on public.organizations
  for update to authenticated
  using (public.my_role(id) in ('owner', 'admin'))
  with check (public.my_role(id) in ('owner', 'admin'));

-- Team: members see their teammates; each person edits only their own
-- name/phone/bio (column grants below). Roles change through the server.
create policy "members read their team" on public.members
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members edit their own profile" on public.members
  for update to authenticated
  using (user_id = auth.uid() and active)
  with check (user_id = auth.uid());
revoke insert, update, delete on public.members from anon, authenticated;
grant update (display_name, phone, bio) on public.members to authenticated;

-- Quotes: any active member reads and writes; no hard deletes.
create policy "members read quotes" on public.quotes
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add quotes" on public.quotes
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit quotes" on public.quotes
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);
revoke delete on public.quotes from anon, authenticated;

-- Pricebook and templates: everyone reads; owners/admins change.
create policy "members read pricebook" on public.catalog_items
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "admins add pricebook" on public.catalog_items
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "admins edit pricebook" on public.catalog_items
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));
revoke delete on public.catalog_items from anon, authenticated;

create policy "members read templates" on public.templates
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "admins add templates" on public.templates
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "admins edit templates" on public.templates
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));
revoke delete on public.templates from anon, authenticated;

-- The public (anon) key gets nothing at all.
revoke all on public.organizations, public.members, public.quotes, public.catalog_items, public.templates from anon;
revoke execute on function public.my_role(uuid) from anon;
