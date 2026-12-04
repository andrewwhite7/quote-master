-- Output column `id` shadows an unqualified ON CONFLICT column inside
-- PL/pgSQL. Name the table constraints explicitly.
create or replace function public.tech_upsert_quote(p_org_id uuid, p_id text, p_number integer, p_data jsonb)
returns table (id text, number integer, data jsonb)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  clean jsonb;
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  select q.data into old_data from public.quotes q where q.org_id = p_org_id and q.id = p_id for update;
  clean := case when old_data is null then public.without_costs(p_data) else public.merge_quote_private(old_data, p_data) end;
  insert into public.quotes (org_id, id, number, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, p_number, clean, false, auth.uid(), auth.uid())
  on conflict on constraint quotes_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select q.id, q.number, public.without_costs(q.data) from public.quotes q where q.org_id = p_org_id and q.id = p_id;
end
$$;

create or replace function public.tech_upsert_job(p_org_id uuid, p_id text, p_data jsonb)
returns table (id text)
language plpgsql security definer
set search_path = public
as $$
declare
  old_data jsonb;
  clean jsonb;
  assignee text := coalesce(p_data ->> 'assigneeId', '');
  next_status text;
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  if assignee not in ('', auth.uid()::text) then raise exception 'not assigned to this job' using errcode = '42501'; end if;
  select j.data into old_data from public.jobs j where j.org_id = p_org_id and j.id = p_id for update;
  if old_data is not null and coalesce(old_data ->> 'assigneeId', '') not in ('', auth.uid()::text) then
    raise exception 'not assigned to this job' using errcode = '42501';
  end if;
  clean := case when old_data is null then public.job_without_money(p_data) else public.merge_job_private(old_data, p_data) end;
  next_status := clean ->> 'status';
  if next_status not in ('scheduled', 'in_progress', 'completed', 'cancelled') then
    clean := jsonb_set(clean, '{status}', to_jsonb(coalesce(old_data ->> 'status', 'scheduled')));
  end if;
  insert into public.jobs (org_id, id, data, deleted, created_by, updated_by)
    values (p_org_id, p_id, clean, false, auth.uid(), auth.uid())
  on conflict on constraint jobs_pkey do update set data = excluded.data, deleted = false, updated_by = auth.uid();
  return query select j.id from public.jobs j where j.org_id = p_org_id and j.id = p_id;
end
$$;
