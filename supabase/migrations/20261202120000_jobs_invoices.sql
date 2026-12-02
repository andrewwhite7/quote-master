-- Jobs and invoices. Same model as quotes and customers: the app's own object
-- in `data`, keyed by the id the app generated (so they can be made offline),
-- soft-deleted only, readable and writable by every active team member
-- (techs run jobs and take payment in the driveway).

-- ---------------------------------------------------------------- jobs
create table public.jobs (
  org_id         uuid not null references public.organizations(id) on delete cascade,
  id             text not null,
  data           jsonb not null,
  status         text generated always as (data ->> 'status') stored,
  scheduled_date text generated always as (data ->> 'scheduledDate') stored,
  customer_name  text generated always as (data -> 'customer' ->> 'name') stored,
  deleted        boolean not null default false,
  created_by     uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by     uuid default auth.uid() references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (org_id, id)
);
create index jobs_sync_idx on public.jobs (org_id, updated_at);

-- ---------------------------------------------------------------- invoices
alter table public.organizations add column next_invoice_number integer not null default 1001;

create table public.invoices (
  org_id     uuid not null references public.organizations(id) on delete cascade,
  id         text not null,
  number     integer,
  data       jsonb not null,
  status     text generated always as (data ->> 'status') stored,
  job_id     text generated always as (data ->> 'jobId') stored,
  deleted    boolean not null default false,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id),
  unique (org_id, number)
);
create index invoices_sync_idx on public.invoices (org_id, updated_at);

-- Invoice numbers work like quote numbers: the device proposes one (it may be
-- offline); the server keeps it if free, otherwise gives the next free one.
-- Once set it never changes.
create function public.assign_invoice_number()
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
    if exists (select 1 from public.invoices where org_id = new.org_id and id = new.id) then
      return new;
    end if;
    select next_invoice_number into next_n from public.organizations where id = new.org_id for update;
    if new.number is null
       or exists (select 1 from public.invoices where org_id = new.org_id and number = new.number) then
      new.number := greatest(
        next_n,
        (select coalesce(max(number), 0) + 1 from public.invoices where org_id = new.org_id)
      );
    end if;
    update public.organizations set next_invoice_number = greatest(next_n, new.number + 1) where id = new.org_id;
  end if;
  new.data := jsonb_set(new.data, '{number}', to_jsonb(new.number));
  return new;
end
$$;
create trigger assign_number before insert or update on public.invoices
  for each row execute function public.assign_invoice_number();

-- A recorded payment can't be erased by a device that hadn't seen it yet.
create function public.keep_payment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if jsonb_typeof(old.data -> 'payment') = 'object'
     and coalesce(jsonb_typeof(new.data -> 'payment'), 'null') <> 'object' then
    new.data := jsonb_set(new.data, '{payment}', old.data -> 'payment');
    new.data := jsonb_set(new.data, '{status}', '"paid"');
  end if;
  return new;
end
$$;
create trigger a_keep_payment before update on public.invoices
  for each row execute function public.keep_payment();

-- ---------------------------------------------------------------- shared triggers
create or replace function public.touch_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('quotes', 'catalog_items', 'templates', 'customers', 'jobs', 'invoices') then
    new.updated_by := auth.uid();
  end if;
  return new;
end
$$;
create trigger touch before update on public.jobs     for each row execute function public.touch_row();
create trigger touch before update on public.invoices for each row execute function public.touch_row();

-- ---------------------------------------------------------------- row level security
alter table public.jobs     enable row level security;
alter table public.invoices enable row level security;

create policy "members read jobs" on public.jobs
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add jobs" on public.jobs
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit jobs" on public.jobs
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);

create policy "members read invoices" on public.invoices
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add invoices" on public.invoices
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit invoices" on public.invoices
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);

revoke delete on public.jobs, public.invoices from anon, authenticated;
revoke all on public.jobs, public.invoices from anon;
