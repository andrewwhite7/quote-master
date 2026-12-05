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
--
-- Revisions: warranties carry the same `rev` as quotes/jobs/invoices
-- (20261208100000_row_revisions): an upload names the revision its copy
-- is based on, and a0_check_rev drops a stale-based one before anything
-- merges it, so a tech's offline claim and the office's edit can't
-- silently overwrite each other.

create table public.warranties (
  org_id        uuid not null references public.organizations(id) on delete cascade,
  id            text not null,
  customer_id   text generated always as (data ->> 'customerId') stored,
  job_id        text generated always as (data ->> 'jobId') stored,
  customer_name text generated always as (data -> 'customer' ->> 'name') stored,
  data          jsonb not null,
  rev           bigint not null default 0,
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
-- Same stale-upload guard as quotes/jobs/invoices (function defined in
-- 20261208100000_row_revisions; "a0_" sorts before the other triggers).
create trigger a0_check_rev before update on public.warranties for each row execute function public.check_rev();

alter table public.warranties enable row level security;

-- Reads are member-wide (records hold no money). Direct writes are
-- office-only: techs write through the security-definer functions below,
-- the same treatment quotes and jobs got in 20261206140000 — so a tech's
-- device cannot alter terms, void state or transfer state at the
-- database level, whatever its screens allow.
create policy "members read warranties" on public.warranties
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "owners admins add warranties" on public.warranties
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins edit warranties" on public.warranties
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));

revoke delete on public.warranties from anon, authenticated;
revoke all on public.warranties from anon;

-- ------------------------------------------------------------------ techs
-- What a tech's upload may change on an EXISTING record: its claims, and
-- only by appending. A claim already on the record keeps the server's
-- version (its outcome is office work); claims the device logged offline
-- are appended. Everything else — components and their terms, void and
-- transfer state, customer, start date, notes — stays exactly as the
-- server has it, whatever the device sent.
create function public.merge_warranty_for_tech(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  claim jsonb;
  merged jsonb := coalesce(old_data -> 'claims', '[]'::jsonb);
  result jsonb := old_data;
begin
  for claim in select value from jsonb_array_elements(coalesce(new_data -> 'claims', '[]'::jsonb)) value loop
    if not exists (
      select 1 from jsonb_array_elements(merged) e where e.value ->> 'id' = claim ->> 'id'
    ) then
      merged := merged || jsonb_build_array(claim);
    end if;
  end loop;
  result := jsonb_set(result, '{claims}', merged);
  return result;
end
$$;

-- A tech's warranty write: a brand-new record (generated on their device
-- when they complete a job) is stored as sent; an existing record goes
-- through merge_warranty_for_tech. p_rev mirrors the other tech upserts:
-- a stale base returns no row, and the device downloads and retries.
create function public.tech_upsert_warranty(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
returns table (id text, rev bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  select w.data, w.rev into old_data, old_rev from public.warranties w where w.org_id = p_org_id and w.id = p_id for update;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then return; end if;
  clean := case when old_data is null then p_data else public.merge_warranty_for_tech(old_data, p_data) end;
  insert into public.warranties (org_id, id, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, clean, false, auth.uid(), auth.uid())
  on conflict on constraint warranties_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select w.id, w.rev from public.warranties w where w.org_id = p_org_id and w.id = p_id;
end
$$;

-- Sync protocol only (the app voids records; it never deletes them): a
-- record that vanished on a tech's device is marked deleted server-side.
create function public.tech_delete_warranties(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.warranties set deleted = true
    where org_id = p_org_id and id = any(p_ids);
end
$$;

revoke execute on function public.merge_warranty_for_tech(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) from public, anon;
revoke execute on function public.tech_delete_warranties(uuid, text[]) from public, anon;
grant execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) to authenticated;
grant execute on function public.tech_delete_warranties(uuid, text[]) to authenticated;
