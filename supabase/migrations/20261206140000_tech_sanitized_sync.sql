-- Techs can prepare customer-facing quotes and update assigned field work, but
-- raw quote/job rows contain private costs and job prices. Replace direct table
-- access with sanitized RPCs that preserve private values on write.

create or replace function public.merge_line_private(old_items jsonb, new_items jsonb, preserve_price boolean)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  item jsonb;
  old_item jsonb;
  result jsonb := '[]'::jsonb;
begin
  for item in select value from jsonb_array_elements(coalesce(new_items, '[]'::jsonb)) value loop
    item := item - 'cost';
    select value into old_item
      from jsonb_array_elements(coalesce(old_items, '[]'::jsonb)) value
      where value ->> 'id' = item ->> 'id' limit 1;
    if old_item ? 'cost' then item := item || jsonb_build_object('cost', old_item -> 'cost'); end if;
    if preserve_price then
      item := item || jsonb_build_object('price', coalesce(old_item -> 'price', '0'::jsonb));
    end if;
    result := result || jsonb_build_array(item);
    old_item := null;
  end loop;
  return result;
end
$$;

create or replace function public.merge_quote_private(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  option_data jsonb;
  old_option jsonb;
  options_result jsonb := '[]'::jsonb;
  result jsonb := public.without_costs(new_data);
begin
  for option_data in select value from jsonb_array_elements(coalesce(result -> 'options', '[]'::jsonb)) value loop
    select value into old_option
      from jsonb_array_elements(coalesce(old_data -> 'options', '[]'::jsonb)) value
      where value ->> 'id' = option_data ->> 'id' limit 1;
    option_data := jsonb_set(option_data, '{items}', public.merge_line_private(old_option -> 'items', option_data -> 'items', false));
    options_result := options_result || jsonb_build_array(option_data);
    old_option := null;
  end loop;
  result := jsonb_set(result, '{options}', options_result);
  result := jsonb_set(result, '{addOns}', public.merge_line_private(old_data -> 'addOns', result -> 'addOns', false));
  return result;
end
$$;

create or replace function public.job_without_money(value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  clean jsonb := public.without_costs(value) - 'invoiceId';
  item jsonb;
  items_result jsonb := '[]'::jsonb;
begin
  for item in select entry.item_data from jsonb_array_elements(coalesce(clean -> 'items', '[]'::jsonb)) as entry(item_data) loop
    items_result := items_result || jsonb_build_array((item - 'cost') || jsonb_build_object('price', 0));
  end loop;
  return jsonb_set(clean, '{items}', items_result);
end
$$;

create or replace function public.merge_job_private(old_data jsonb, new_data jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  result jsonb := public.job_without_money(new_data);
begin
  result := jsonb_set(result, '{items}', public.merge_line_private(old_data -> 'items', result -> 'items', true));
  if old_data ? 'invoiceId' then result := result || jsonb_build_object('invoiceId', old_data -> 'invoiceId'); end if;
  return result;
end
$$;

create or replace function public.tech_quote_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, number integer, data jsonb, deleted boolean, view_count integer, last_viewed_at timestamptz, updated_at timestamptz)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select q.id, q.number, public.without_costs(q.data), q.deleted, q.view_count, q.last_viewed_at, q.updated_at
    from public.quotes q
    where q.org_id = p_org_id and (p_since is null or q.updated_at >= p_since)
    order by q.updated_at limit 1000;
end
$$;

create or replace function public.tech_job_rows(p_org_id uuid, p_since timestamptz default null)
returns table (id text, data jsonb, deleted boolean, updated_at timestamptz)
language plpgsql security definer stable
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  return query
    select j.id, public.job_without_money(j.data), j.deleted, j.updated_at
    from public.jobs j
    where j.org_id = p_org_id
      and coalesce(j.data ->> 'assigneeId', '') in ('', auth.uid()::text)
      and (p_since is null or j.updated_at >= p_since)
    order by j.updated_at limit 1000;
end
$$;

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

create or replace function public.tech_delete_quotes(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.quotes set deleted = true where org_id = p_org_id and id = any(p_ids);
end
$$;

create or replace function public.tech_delete_jobs(p_org_id uuid, p_ids text[])
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  if public.my_role(p_org_id) <> 'tech' then raise exception 'not authorized' using errcode = '42501'; end if;
  update public.jobs set deleted = true
    where org_id = p_org_id and id = any(p_ids)
      and coalesce(data ->> 'assigneeId', '') in ('', auth.uid()::text);
end
$$;

revoke execute on function public.merge_line_private(jsonb, jsonb, boolean) from public, anon, authenticated;
revoke execute on function public.merge_quote_private(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.job_without_money(jsonb) from public, anon, authenticated;
revoke execute on function public.merge_job_private(jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.tech_quote_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_job_rows(uuid, timestamptz) from public, anon;
revoke execute on function public.tech_upsert_quote(uuid, text, integer, jsonb) from public, anon;
revoke execute on function public.tech_upsert_job(uuid, text, jsonb) from public, anon;
revoke execute on function public.tech_delete_quotes(uuid, text[]) from public, anon;
revoke execute on function public.tech_delete_jobs(uuid, text[]) from public, anon;
grant execute on function public.tech_quote_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_job_rows(uuid, timestamptz) to authenticated;
grant execute on function public.tech_upsert_quote(uuid, text, integer, jsonb) to authenticated;
grant execute on function public.tech_upsert_job(uuid, text, jsonb) to authenticated;
grant execute on function public.tech_delete_quotes(uuid, text[]) to authenticated;
grant execute on function public.tech_delete_jobs(uuid, text[]) to authenticated;

-- Raw cost-bearing rows are office-only. Tech access is exclusively through
-- the sanitized functions above.
drop policy if exists "members read quotes" on public.quotes;
drop policy if exists "members add quotes" on public.quotes;
drop policy if exists "members edit quotes" on public.quotes;
create policy "owners admins read quotes" on public.quotes
  for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins add quotes" on public.quotes
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins edit quotes" on public.quotes
  for update to authenticated using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));

drop policy if exists "techs read their jobs" on public.jobs;
drop policy if exists "techs edit their jobs" on public.jobs;
drop policy if exists "members add jobs" on public.jobs;
create policy "owners admins add jobs" on public.jobs
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
