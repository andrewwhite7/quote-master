-- Row revisions: a device can no longer overwrite a newer save it hasn't seen.
--
-- Every quote, job and invoice gets a revision number that the server bumps on
-- each change. A device sends the revision its copy is based on; if someone
-- else has saved since, the server keeps theirs and leaves this row out of its
-- reply. The device then downloads the newer copy, puts its own changes on top
-- of it, and sends again. (Before this, whichever device uploaded last
-- replaced the whole row, so a phone could undo an edit made in the office a
-- moment earlier: roles.spec qty 3 -> 1.)
--
-- Backward compatible: a device on an older build sends no revision, and the
-- server treats its upload exactly as before (last upload wins). Server-side
-- changes (customer approvals, payments, deletions, view counts) don't send a
-- revision either, so they always apply and just bump it.

alter table public.quotes   add column rev bigint not null default 0;
alter table public.jobs     add column rev bigint not null default 0;
alter table public.invoices add column rev bigint not null default 0;

-- Runs before every other update trigger (they fire in name order, and "a0_"
-- sorts before "a_keep_..."), so a stale upload is dropped before anything
-- merges it.
create function public.check_rev()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- An update that doesn't mention rev leaves new.rev = old.rev and passes.
  -- One that names an older revision was based on a copy that's out of date:
  -- skip this row (the rest of a batch still saves).
  if new.rev is distinct from old.rev then
    return null;
  end if;
  new.rev := old.rev + 1;
  return new;
end
$$;

create trigger a0_check_rev before update on public.quotes   for each row execute function public.check_rev();
create trigger a0_check_rev before update on public.jobs     for each row execute function public.check_rev();
create trigger a0_check_rev before update on public.invoices for each row execute function public.check_rev();

-- ------------------------------------------------------------------ techs
-- Techs read and write through these functions, so they carry rev too. The
-- return types change, so they are dropped and recreated (with the same
-- permissions). p_rev defaults to null: an older build that doesn't send it
-- keeps working as before.

drop function public.tech_quote_rows(uuid, timestamptz);
create function public.tech_quote_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, number integer, data jsonb, deleted boolean, view_count integer, last_viewed_at timestamptz, updated_at timestamptz, rev bigint)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select q.id, q.number, public.without_costs(q.data), q.deleted, q.view_count, q.last_viewed_at, q.updated_at, q.rev
    from public.quotes q
    where q.org_id = p_org_id and (p_since is null or q.updated_at >= p_since)
    order by q.updated_at limit 1000;
end
$$;

drop function public.tech_job_rows(uuid, timestamptz);
create function public.tech_job_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, updated_at timestamptz, rev bigint)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select j.id, public.job_without_money(j.data), j.deleted, j.updated_at, j.rev
    from public.jobs j
    where j.org_id = p_org_id
      and coalesce(j.data ->> 'assigneeId', '') in ('', auth.uid()::text)
      and (p_since is null or j.updated_at >= p_since)
    order by j.updated_at limit 1000;
end
$$;

-- Same body as 20261207120000, plus: a stale p_rev returns no row (the
-- device takes that as "download and retry"), and the reply carries rev.
drop function public.tech_upsert_quote(uuid, text, integer, jsonb);
create function public.tech_upsert_quote(p_org_id uuid, p_id text, p_number integer, p_data jsonb, p_rev bigint default null)
returns table (id text, number integer, data jsonb, rev bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  clean jsonb;
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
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

-- Same body as 20261206160000, plus the same rev handling.
drop function public.tech_upsert_job(uuid, text, jsonb);
create function public.tech_upsert_job(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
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
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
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

revoke execute on function public.tech_quote_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_job_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_upsert_quote(uuid, text, integer, jsonb, bigint) from public, anon;
revoke execute on function public.tech_upsert_job(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_quote_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_job_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_upsert_quote(uuid, text, integer, jsonb, bigint) to authenticated;
grant execute on function public.tech_upsert_job(uuid, text, jsonb, bigint) to authenticated;
