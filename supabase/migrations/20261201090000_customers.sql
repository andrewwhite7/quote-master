-- Saved customers. Same shape and sync model as quotes: the app's own object
-- in `data`, keyed by the id the app generated, soft-deleted only.
create table public.customers (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  id         text not null,
  data       jsonb not null,
  name       text generated always as (data ->> 'name') stored,
  deleted    boolean not null default false,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id)
);
create index customers_sync_idx on public.customers (org_id, updated_at);

create or replace function public.touch_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('quotes', 'catalog_items', 'templates', 'customers') then
    new.updated_by := auth.uid();
  end if;
  return new;
end
$$;
create trigger touch before update on public.customers for each row execute function public.touch_row();

alter table public.customers enable row level security;

-- Every active member (techs included) can look up, add and edit customers.
create policy "members read customers" on public.customers
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add customers" on public.customers
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit customers" on public.customers
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);
revoke delete on public.customers from anon, authenticated;
revoke all on public.customers from anon;
