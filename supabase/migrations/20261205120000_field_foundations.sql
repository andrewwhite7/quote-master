-- Field foundations: equipment records, job photos, and role permissions.
--
-- - equipment: doors/openers at a customer's address, with spring specs and
--   warranty terms (the warranty register in a later phase reads these).
-- - photos: metadata for full-resolution job photos in the private
--   job-photos bucket. The files themselves are uploaded by the app's queue.
-- - Roles: owners/admins see everything. Techs see and update their own
--   (or unassigned) jobs, and can read customers/equipment/photos, but the
--   company's invoices (revenue) are office-only.

-- ---------------------------------------------------------------- equipment
create table public.equipment (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  id          text not null,
  customer_id text generated always as (data ->> 'customerId') stored,
  kind        text generated always as (data ->> 'kind') stored,
  data        jsonb not null,
  deleted     boolean not null default false,
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (org_id, id)
);
create index equipment_sync_idx on public.equipment (org_id, updated_at);
create index equipment_customer_idx on public.equipment (org_id, customer_id);

-- ---------------------------------------------------------------- photos
create table public.photos (
  org_id       uuid not null references public.organizations(id) on delete cascade,
  id           text not null,
  job_id       text generated always as (data ->> 'jobId') stored,
  customer_id  text generated always as (data ->> 'customerId') stored,
  equipment_id text generated always as (data ->> 'equipmentId') stored,
  data         jsonb not null,
  deleted      boolean not null default false,
  created_by   uuid default auth.uid() references auth.users(id) on delete set null,
  updated_by   uuid default auth.uid() references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (org_id, id)
);
create index photos_sync_idx on public.photos (org_id, updated_at);
create index photos_job_idx on public.photos (org_id, job_id);
create index photos_customer_idx on public.photos (org_id, customer_id);

create or replace function public.touch_row()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if tg_table_name in ('quotes', 'catalog_items', 'templates', 'customers', 'jobs', 'invoices', 'equipment', 'photos') then
    new.updated_by := auth.uid();
  end if;
  return new;
end
$$;
create trigger touch before update on public.equipment for each row execute function public.touch_row();
create trigger touch before update on public.photos    for each row execute function public.touch_row();

alter table public.equipment enable row level security;
alter table public.photos    enable row level security;

create policy "members read equipment" on public.equipment
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add equipment" on public.equipment
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit equipment" on public.equipment
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);

create policy "members read photos" on public.photos
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members add photos" on public.photos
  for insert to authenticated with check (public.my_role(org_id) is not null);
create policy "members edit photos" on public.photos
  for update to authenticated
  using (public.my_role(org_id) is not null)
  with check (public.my_role(org_id) is not null);

revoke delete on public.equipment, public.photos from anon, authenticated;
revoke all on public.equipment, public.photos from anon;

-- ---------------------------------------------------------------- photo storage
-- Private, full-resolution originals. Path: <org id>/<job id>/<photo id>.<ext>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('job-photos', 'job-photos', false, 26214400, array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "members read job photos" on storage.objects
  for select to authenticated
  using (bucket_id = 'job-photos' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);
create policy "members upload job photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'job-photos' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);
create policy "members replace job photos" on storage.objects
  for update to authenticated
  using (bucket_id = 'job-photos' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);
create policy "members delete job photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'job-photos' and public.my_role(((storage.foldername(name))[1])::uuid) is not null);

-- ---------------------------------------------------------------- job permissions
-- Owners/admins: everything. Techs: assigned or unassigned jobs (the dispatch
-- pool), but not invoices/revenue.
drop policy if exists "members read jobs" on public.jobs;
drop policy if exists "members edit jobs" on public.jobs;
create policy "owners admins read jobs" on public.jobs
  for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
create policy "techs read their jobs" on public.jobs
  for select to authenticated
  using (public.my_role(org_id) = 'tech' and coalesce(data ->> 'assigneeId', '') in ('', auth.uid()::text));
create policy "owners admins edit jobs" on public.jobs
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "techs edit their jobs" on public.jobs
  for update to authenticated
  using (public.my_role(org_id) = 'tech' and coalesce(data ->> 'assigneeId', '') in ('', auth.uid()::text))
  with check (public.my_role(org_id) = 'tech' and coalesce(data ->> 'assigneeId', '') in ('', auth.uid()::text));

-- Invoices are revenue: office only. Techs can still create one when they
-- complete a job (insert), but can't read the company's invoices back.
drop policy if exists "members read invoices" on public.invoices;
drop policy if exists "members edit invoices" on public.invoices;
create policy "owners admins read invoices" on public.invoices
  for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins edit invoices" on public.invoices
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));
