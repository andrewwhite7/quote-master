-- #197: tech_upsert_warranty ignored the soft-delete flag. A re-sent upload
-- for a warranty the office deleted was merged into the deleted row, the
-- device marked it synced, and the tech believed the edit was saved.
--
-- Now a write to a deleted row is refused with SQLSTATE 'WD410' (distinct
-- from 42501, which means "not allowed"). The sync client treats WD410 as
-- "the office removed this warranty", the same as a one-row pull that
-- finds nothing (#195). The check runs before the rev check, so a stale
-- rev cannot hide it as a silent skip. Nothing else about the function
-- changes. Office writes (direct table access) are untouched.
create or replace function public.tech_upsert_warranty(p_org_id uuid, p_id text, p_data jsonb, p_rev bigint default null)
returns table (id text, rev bigint)
language plpgsql
security definer
set search_path = public
as $$
declare
  old_data jsonb;
  old_rev bigint;
  old_deleted boolean;
  clean jsonb;
begin
  if public.my_role(p_org_id) is distinct from 'tech' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select w.data, w.rev, w.deleted into old_data, old_rev, old_deleted
  from public.warranties w
  where w.org_id = p_org_id and w.id = p_id
  for update;
  if found and old_deleted then
    raise exception 'warranty was deleted' using errcode = 'WD410';
  end if;
  if old_data is not null and p_rev is not null and p_rev <> old_rev then
    return;
  end if;
  if old_data is null then
    clean := public.warranty_record_for_tech_insert(p_org_id, p_id, p_data);
    insert into public.warranties (org_id, id, data, deleted, created_by, updated_by)
      values (p_org_id, p_id, clean, false, auth.uid(), auth.uid());
  else
    clean := public.merge_warranty_for_tech(old_data, p_data);
    if clean is distinct from old_data then
      update public.warranties w
        set data = clean, updated_by = auth.uid()
        where w.org_id = p_org_id and w.id = p_id;
    end if;
  end if;
  if old_data is null then
    select w.data into clean
    from public.warranties w
    where w.org_id = p_org_id and w.id = p_id;
    if coalesce(clean ->> 'equipmentId', '') <> '' then
      update public.warranties w
      set data = s.next_data
      from (
        select w2.id as row_id, public.warranty_with_supersede(w2.data, clean) as next_data
        from public.warranties w2
        where w2.org_id = p_org_id
          and w2.id <> p_id
          and w2.deleted = false
          and coalesce(w2.data ->> 'voidedAt', '') = ''
      ) s
      where w.org_id = p_org_id
        and w.id = s.row_id
        and s.next_data is distinct from w.data;
    end if;
  end if;
  return query
    select w.id, w.rev
    from public.warranties w
    where w.org_id = p_org_id and w.id = p_id;
end
$$;

revoke execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) from public, anon;
grant execute on function public.tech_upsert_warranty(uuid, text, jsonb, bigint) to authenticated;
