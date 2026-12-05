-- Tech functions fail closed for people outside the company.
--
-- Each of these started with
--   if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized'
-- my_role() is NULL for anyone who isn't an active member of that company,
-- and NULL <> 'tech' is NULL, not true, so the check didn't fire: any
-- signed-in account could read a company's (sanitized) quotes and jobs, and
-- write or delete them, given the company's id. Reproduced on dev
-- (Dec 5, 2026) with an account on no team. (tech_catalog_rows and
-- tech_template_rows already checked `is null` and are fine.)
--
-- Fix: `is distinct from 'tech'` (NULL counts as "not a tech"). The bodies
-- are the latest definitions, otherwise unchanged; signatures and return
-- types are the same, so existing grants carry over.

-- tech_quote_rows: latest body from 20261208100000_row_revisions.sql; only the check changed.
create or replace function public.tech_quote_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, number integer, data jsonb, deleted boolean, view_count integer, last_viewed_at timestamptz, updated_at timestamptz, rev bigint)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select q.id, q.number, public.without_costs(q.data), q.deleted, q.view_count, q.last_viewed_at, q.updated_at, q.rev
    from public.quotes q
    where q.org_id = p_org_id and (p_since is null or q.updated_at >= p_since)
    order by q.updated_at limit 1000;
end
$$;

-- tech_job_rows: latest body from 20261208100000_row_revisions.sql; only the check changed.
create or replace function public.tech_job_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, updated_at timestamptz, rev bigint)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select j.id, public.job_without_money(j.data), j.deleted, j.updated_at, j.rev
    from public.jobs j
    where j.org_id = p_org_id
      and coalesce(j.data ->> 'assigneeId', '') in ('', auth.uid()::text)
      and (p_since is null or j.updated_at >= p_since)
    order by j.updated_at limit 1000;
end
$$;

-- tech_upsert_quote: latest body from 20261208100000_row_revisions.sql; only the check changed.
create or replace function public.tech_upsert_quote(p_org_id uuid, p_id text, p_number integer, p_data jsonb, p_rev bigint default null)
returns table (id text, number integer, data jsonb, rev bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  select q.data, q.rev into old_data, old_rev from public.quotes q where q.org_id = p_org_id and q.id = p_id for update;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then return; end if;
  clean := case when old_data is null then public.without_costs(p_data) else public.merge_quote_private(old_data, p_data) end;
  clean := public.tech_lock_prices(p_org_id, coalesce(old_data, '{}'::jsonb), clean);
  clean := public.tech_approval_rules(coalesce(old_data, '{}'::jsonb), clean);
  insert into public.quotes (org_id, id, number, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, p_number, clean, false, auth.uid(), auth.uid())
  on conflict on constraint quotes_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select q.id, q.number, public.without_costs(q.data), q.rev from public.quotes q where q.org_id = p_org_id and q.id = p_id;
end
$$;

-- tech_upsert_job: latest body from 20261208100000_row_revisions.sql; only the check changed.
create or replace function public.tech_upsert_job(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
returns table (id text, rev bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
  assignee text := coalesce(p_data ->> 'assigneeId', '');
  next_status text;
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  if assignee not in ('', auth.uid()::text) then raise exception 'not assigned to this job' using errcode = '42501'; end if;
  select j.data, j.rev into old_data, old_rev from public.jobs j where j.org_id = p_org_id and j.id = p_id for update;
  if old_data is not null and coalesce(old_data ->> 'assigneeId', '') not in ('', auth.uid()::text) then
    raise exception 'not assigned to this job' using errcode = '42501';
  end if;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then return; end if;
  clean := case when old_data is null then public.job_without_money(p_data) else public.merge_job_private(old_data, p_data) end;
  next_status := clean ->> 'status';
  if next_status not in ('scheduled', 'in_progress', 'completed', 'cancelled') then
    clean := jsonb_set(clean, '{status}', to_jsonb(coalesce(old_data ->> 'status', 'scheduled')));
  end if;
  insert into public.jobs (org_id, id, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, clean, false, auth.uid(), auth.uid())
  on conflict on constraint jobs_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select j.id, j.rev from public.jobs j where j.org_id = p_org_id and j.id = p_id;
end
$$;

-- tech_delete_quotes: latest body from 20261206140000_tech_sanitized_sync.sql; only the check changed.
create or replace function public.tech_delete_quotes(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.quotes set deleted = true where org_id = p_org_id and id = any(p_ids);
end
$$;

-- tech_delete_jobs: latest body from 20261206140000_tech_sanitized_sync.sql; only the check changed.
create or replace function public.tech_delete_jobs(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) is distinct from 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.jobs set deleted = true
    where org_id = p_org_id and id = any(p_ids)
      and coalesce(data ->> 'assigneeId', '') in ('', auth.uid()::text);
end
$$;
