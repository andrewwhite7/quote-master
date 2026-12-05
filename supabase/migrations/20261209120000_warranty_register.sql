-- Warranty register: one record per completed job, with per-component
-- coverage terms, so the office (or a tech in the driveway) can answer
-- "what did we install for this customer, and what's still covered?"
--
-- Same document shape as every other synced table: the app's record lives
-- in `data` jsonb; a few generated columns are lifted out for lookup.
-- Records hold component names and dates only — never prices or costs —
-- which is what makes them safe for techs to read (see field_foundations:
-- invoices stay office-only, equipment is member-wide; this mirrors
-- equipment).

create table public.warranties (
  org_id        uuid not null references public.organizations(id) on delete cascade,
  id            text not null,
  customer_id   text generated always as (data ->> 'customerId') stored,
  job_id        text generated always as (data ->> 'jobId') stored,
  customer_name text generated always as (data -> 'customer' ->> 'name') stored,
  data          jsonb not null,
  deleted       boolean not null default false,
  created_by    uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by    uuid default auth.uid() references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (org_id, id)
);
create index warranties_sync_idx     on public.warranties (org_id, updated_at);
create index warranties_customer_idx on public.warranties (org_id, customer_id);
create index warranties_job_idx      on public.warranties (org_id, job_id);

create or replace function public.touch_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('quotes', 'catalog_items', 'templates', 'customers', 'jobs', 'invoices', 'equipment', 'photos', 'warranties') then
    new.updated_by := auth.uid();
  end if;
  return new;
end
$$;
create trigger touch before update on public.warranties for each row execute function public.touch_row();

alter table public.warranties enable row level security;

-- Mirrors equipment: every active member can read and write. Term edits and
-- voids are office-only in the app's UI; a tech's offline claim log must be
-- able to sync, and per-field rules aren't expressible in this schema.
create policy "members read warranties" on public.warranties
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add warranties" on public.warranties
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit warranties" on public.warranties
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);

revoke delete on public.warranties from anon, authenticated;
revoke all on public.warranties from anon;
