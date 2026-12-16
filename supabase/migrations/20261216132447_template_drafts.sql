-- Draft quote templates from an imported Housecall Pro price book (issue #375).
--
-- Drafts live in their own table. They are not quote templates, and nothing
-- here inserts into public.templates until an owner or admin saves one.
-- The company comes from the caller's earliest active membership, never from
-- a company id on the request. Prices are the catalog item's jsonb price
-- after a numeric match: this file does not round, rewrite, or invent one.
--
-- Usage rows are service-role only. They hold who, when, and an estimated
-- cent count. No price book and no model text.

create table public.template_drafts (
  org_id uuid not null references public.organizations(id) on delete cascade,
  id text not null,
  status text not null default 'pending',
  template jsonb not null,
  evidence jsonb not null default '{}'::jsonb,
  saved_template_id text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id),
  constraint template_drafts_status_chk
    check (status in ('pending', 'saved', 'discarded', 'replaced'))
);

comment on table public.template_drafts is
  'Office-only draft templates. Not live until save copies one into public.templates.';

create index template_drafts_pending_idx
  on public.template_drafts (org_id, created_at)
  where status = 'pending';

alter table public.template_drafts enable row level security;
alter table public.template_drafts force row level security;

create policy "office read template drafts" on public.template_drafts
  for select to authenticated
  using ((select public.my_role(org_id)) in ('owner', 'admin'));

create policy "office update template drafts" on public.template_drafts
  for update to authenticated
  using ((select public.my_role(org_id)) in ('owner', 'admin'))
  with check ((select public.my_role(org_id)) in ('owner', 'admin'));

grant select, update on public.template_drafts to authenticated;
revoke insert, delete on public.template_drafts from anon, authenticated;
revoke all on public.template_drafts from anon;

-- Reject a line whose catalog id or unit price is not this company's item.
-- On success the returned price is the catalog jsonb number, not the input.
create function public.template_draft_line(company uuid, line jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  item_id text;
  item_data jsonb;
  variant jsonb;
  have numeric;
  want numeric;
  qty integer;
  built jsonb;
  cname text;
begin
  if jsonb_typeof(line) is distinct from 'object'
     or coalesce(line->>'catalogId', '') = ''
     or coalesce(line->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$'
     or length(line->>'price') > 20 then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;
  have := (line->>'price')::numeric;

  select c.id, c.data into item_id, item_data
  from public.catalog_items c
  where c.org_id = company and c.id = line->>'catalogId' and not c.deleted;
  if item_id is null then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(line->>'variantId', '')), '') is not null then
    select v into variant
    from jsonb_array_elements(
      case when jsonb_typeof(item_data->'variants') = 'array' then item_data->'variants' else '[]'::jsonb end
    ) v
    where v->>'id' = line->>'variantId'
    limit 1;
    if variant is null or coalesce(variant->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
      raise exception 'A line does not match a price book item.' using errcode = '22023';
    end if;
    want := (variant->>'price')::numeric;
  else
    if coalesce(item_data->>'price', '') !~ '^-?[0-9]+(\.[0-9]+)?$' then
      raise exception 'A line does not match a price book item.' using errcode = '22023';
    end if;
    want := (item_data->>'price')::numeric;
  end if;
  if have is distinct from want then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if line ? 'qty' and coalesce(line->>'qty', '') !~ '^[0-9]+$' then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;
  qty := coalesce(nullif(line->>'qty', '')::integer, 1);
  if qty < 1 or qty > 99 then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  if nullif(item_data->>'customerName', '') is not null then
    cname := item_data->>'customerName';
  elsif variant is not null then
    cname := coalesce(item_data->>'name', '') || ' - ' || coalesce(variant->>'name', '');
  else
    cname := item_data->>'name';
  end if;
  -- The submitted name has to be that catalog name. A different name is not
  -- rewritten into the right item; the save is rejected.
  if btrim(coalesce(line->>'name', '')) is distinct from btrim(coalesce(cname, '')) then
    raise exception 'A line does not match a price book item.' using errcode = '22023';
  end if;

  built := jsonb_build_object(
    'id', case
      when coalesce(line->>'id', '') ~ '^[A-Za-z0-9-]{1,80}$' then line->>'id'
      else gen_random_uuid()::text
    end,
    'name', cname,
    'qty', qty,
    'catalogId', item_id
  );
  if variant is null then
    built := built || jsonb_build_object('price', item_data->'price');
  else
    built := built || jsonb_build_object('price', variant->'price', 'variantId', to_jsonb(variant->>'id'));
  end if;
  if variant is null and jsonb_typeof(item_data->'cost') = 'number' then
    built := built || jsonb_build_object('cost', item_data->'cost');
  elsif variant is not null and jsonb_typeof(variant->'cost') = 'number' then
    built := built || jsonb_build_object('cost', variant->'cost');
  end if;
  if nullif(item_data->>'description', '') is not null then
    built := built || jsonb_build_object('description', item_data->>'description');
  end if;
  if item_data ? 'warrantyMonths' then
    built := built || jsonb_build_object('warrantyMonths', item_data->'warrantyMonths');
  end if;
  return built;
end;
$$;

create function public.template_draft_checked(company uuid, tpl jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  name text;
  category text;
  opt jsonb;
  line jsonb;
  rebuilt_opts jsonb := '[]'::jsonb;
  rebuilt_items jsonb;
  tier text;
  oname text;
  addon text;
  seen text[] := '{}';
  addons jsonb := '[]'::jsonb;
  n integer := 0;
begin
  if jsonb_typeof(tpl) is distinct from 'object' then
    raise exception 'Draft template is not valid' using errcode = '22023';
  end if;
  name := btrim(coalesce(tpl->>'name', ''));
  if name = '' or length(name) > 120 then
    raise exception 'Give the draft a name (120 characters or fewer).' using errcode = '22023';
  end if;
  category := left(btrim(coalesce(tpl->>'category', '')), 80);
  if jsonb_typeof(tpl->'options') is distinct from 'array'
     or jsonb_array_length(tpl->'options') < 1
     or jsonb_array_length(tpl->'options') > 8 then
    raise exception 'Draft template is not valid' using errcode = '22023';
  end if;

  for opt in select value from jsonb_array_elements(tpl->'options')
  loop
    if jsonb_typeof(opt) is distinct from 'object'
       or jsonb_typeof(opt->'items') is distinct from 'array'
       or jsonb_array_length(opt->'items') < 1
       or jsonb_array_length(opt->'items') > 12 then
      raise exception 'Draft template is not valid' using errcode = '22023';
    end if;
    rebuilt_items := '[]'::jsonb;
    for line in select value from jsonb_array_elements(opt->'items')
    loop
      rebuilt_items := rebuilt_items || jsonb_build_array(public.template_draft_line(company, line));
    end loop;
    tier := left(btrim(coalesce(opt->>'tier', '')), 40);
    if tier = '' then tier := 'Option'; end if;
    oname := left(btrim(coalesce(opt->>'name', '')), 120);
    if oname = '' then oname := rebuilt_items->0->>'name'; end if;
    rebuilt_opts := rebuilt_opts || jsonb_build_array(jsonb_build_object(
      'id', case
        when coalesce(opt->>'id', '') ~ '^[A-Za-z0-9-]{1,80}$' then opt->>'id'
        else gen_random_uuid()::text
      end,
      'tier', tier,
      'name', oname,
      'tagline', left(btrim(coalesce(opt->>'tagline', '')), 160),
      'badge', left(btrim(coalesce(opt->>'badge', '')), 40),
      'features', '[]'::jsonb,
      'items', rebuilt_items
    ));
    n := n + 1;
  end loop;
  if n < 1 then
    raise exception 'A draft needs at least one priced item.' using errcode = '22023';
  end if;

  if jsonb_typeof(tpl->'addOnIds') = 'array' then
    if jsonb_array_length(tpl->'addOnIds') > 30 then
      raise exception 'Draft template is not valid' using errcode = '22023';
    end if;
    for addon in
      select value #>> '{}'
      from jsonb_array_elements(tpl->'addOnIds')
      where jsonb_typeof(value) = 'string'
    loop
      if addon is null or btrim(addon) = '' or addon = any (seen) then continue; end if;
      if not exists (
        select 1 from public.catalog_items c
        where c.org_id = company and c.id = addon and not c.deleted
      ) then
        raise exception 'A line does not match a price book item.' using errcode = '22023';
      end if;
      seen := seen || addon;
      addons := addons || jsonb_build_array(addon);
    end loop;
  end if;

  return jsonb_build_object(
    'name', name,
    'category', category,
    'options', rebuilt_opts,
    'addOnIds', addons
  );
end;
$$;

create function public.guard_template_draft()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  checked jsonb;
  tpl_id text;
  pos integer;
begin
  if tg_op = 'INSERT' and new.status is distinct from 'pending' then
    raise exception 'Drafts start as drafts.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' then
    if new.org_id is distinct from old.org_id
       or new.id is distinct from old.id
       or new.evidence is distinct from old.evidence
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Draft template is not valid' using errcode = '22023';
    end if;
    if old.status is distinct from 'pending' then
      raise exception 'This draft is already finished' using errcode = '22023';
    end if;
    if new.status not in ('pending', 'saved', 'discarded', 'replaced') then
      raise exception 'Draft template is not valid' using errcode = '22023';
    end if;
    if new.status is distinct from 'saved' then
      new.saved_template_id := old.saved_template_id;
    end if;
  end if;

  new.updated_at := now();
  if new.status in ('discarded', 'replaced') then
    return new;
  end if;
  if jsonb_typeof(new.evidence) is distinct from 'object'
     or length(new.evidence::text) > 20000
     or length(coalesce(new.template::text, '')) > 100000 then
    raise exception 'Draft template is not valid' using errcode = '22023';
  end if;

  checked := public.template_draft_checked(new.org_id, new.template);
  if tg_op = 'UPDATE' and new.status = 'saved' then
    tpl_id := 'tpl-' || gen_random_uuid()::text;
    checked := jsonb_set(checked, '{id}', to_jsonb(tpl_id));
    select coalesce(max(t.position), 0) + 1 into pos
    from public.templates t where t.org_id = new.org_id;
    insert into public.templates (org_id, id, data, position, deleted)
    values (new.org_id, tpl_id, checked, pos, false);
    new.saved_template_id := tpl_id;
  end if;
  new.template := checked;
  return new;
end;
$$;

create trigger guard_template_draft
  before insert or update on public.template_drafts
  for each row execute function public.guard_template_draft();

create function public.draft_office()
returns uuid
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  company uuid;
begin
  select m.org_id into company
  from public.members m
  where m.user_id = auth.uid() and m.active
  order by m.created_at
  limit 1;
  if company is null
     or (public.my_role(company) is distinct from 'owner'
         and public.my_role(company) is distinct from 'admin') then
    raise insufficient_privilege using message = 'Only owners and admins can review draft templates';
  end if;
  return company;
end;
$$;

create function public.save_template_draft(p_id text, p_template jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid := public.draft_office();
  saved text;
begin
  if jsonb_typeof(p_template) is distinct from 'object' then
    raise exception 'Draft template is not valid' using errcode = '22023';
  end if;
  update public.template_drafts d
    set template = p_template, status = 'saved'
    where d.org_id = company and d.id = p_id and d.status = 'pending'
    returning d.saved_template_id into saved;
  if saved is null then
    raise exception 'Draft not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('templateId', saved);
end;
$$;

create function public.discard_template_draft(p_id text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  company uuid := public.draft_office();
begin
  update public.template_drafts d
    set status = 'discarded'
    where d.org_id = company and d.id = p_id and d.status = 'pending';
  if not found then
    raise exception 'Draft not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('discarded', true);
end;
$$;

-- Service role only. The route has already checked the caller and the company.
create function public.store_template_drafts(p_org uuid, p_user uuid, p_drafts jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  d jsonb;
  n integer := 0;
begin
  if p_org is null or p_user is null or jsonb_typeof(p_drafts) is distinct from 'array'
     or jsonb_array_length(p_drafts) > 8 then
    raise exception 'Draft template is not valid' using errcode = '22023';
  end if;
  update public.template_drafts
    set status = 'replaced'
    where org_id = p_org and status = 'pending';
  for d in select value from jsonb_array_elements(p_drafts)
  loop
    if jsonb_typeof(d) is distinct from 'object'
       or coalesce(d->>'id', '') !~ '^draft-[0-9a-f-]{36}$'
       or jsonb_typeof(d->'template') is distinct from 'object'
       or jsonb_typeof(d->'evidence') is distinct from 'object' then
      raise exception 'Draft template is not valid' using errcode = '22023';
    end if;
    insert into public.template_drafts (org_id, id, status, template, evidence, created_by)
    values (p_org, d->>'id', 'pending', d->'template', d->'evidence', p_user);
    n := n + 1;
  end loop;
  return n;
end;
$$;

create table public.template_draft_usage (
  id bigint generated always as identity primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  used_at timestamptz not null default now(),
  est_cents integer not null
);
create index template_draft_usage_org_time on public.template_draft_usage (org_id, used_at desc);
alter table public.template_draft_usage enable row level security;
alter table public.template_draft_usage force row level security;
revoke all on public.template_draft_usage from public, anon, authenticated;

-- True when this company still has a daily slot and room under the monthly
-- cent cap. Reserves p_reserve_cents. Null means stop: do not call the model.
create function public.take_template_draft_slot(
  p_org uuid,
  p_user uuid,
  p_daily_limit int,
  p_month_cap_cents int,
  p_reserve_cents int
) returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  by_org integer;
  month_cents integer;
  slot bigint;
begin
  if p_org is null or p_user is null or p_daily_limit < 1
     or p_month_cap_cents < 1 or p_reserve_cents < 1 then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('template-draft:' || p_org::text, 0));
  delete from public.template_draft_usage where used_at < now() - interval '40 days';
  select count(*) into by_org
  from public.template_draft_usage
  where org_id = p_org and used_at >= now() - interval '1 day';
  select coalesce(sum(est_cents), 0) into month_cents
  from public.template_draft_usage
  where org_id = p_org and used_at >= date_trunc('month', now());
  if by_org >= p_daily_limit or month_cents + p_reserve_cents > p_month_cap_cents then
    return null;
  end if;
  insert into public.template_draft_usage (org_id, user_id, est_cents)
  values (p_org, p_user, p_reserve_cents)
  returning id into slot;
  return slot;
end;
$$;

create function public.settle_template_draft_cost(p_id bigint, p_org uuid, p_cents int)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.template_draft_usage
    set est_cents = least(50, greatest(1, coalesce(p_cents, 1)))
    where id = p_id and org_id = p_org;
end;
$$;

revoke all on function public.template_draft_line(uuid, jsonb) from public, anon;
revoke all on function public.template_draft_checked(uuid, jsonb) from public, anon;
revoke all on function public.guard_template_draft() from public, anon;
revoke all on function public.draft_office() from public, anon;
grant execute on function public.template_draft_line(uuid, jsonb) to authenticated, service_role;
grant execute on function public.template_draft_checked(uuid, jsonb) to authenticated, service_role;
grant execute on function public.guard_template_draft() to authenticated, service_role;
grant execute on function public.draft_office() to authenticated;

revoke all on function public.save_template_draft(text, jsonb) from public, anon;
revoke all on function public.discard_template_draft(text) from public, anon;
grant execute on function public.save_template_draft(text, jsonb) to authenticated;
grant execute on function public.discard_template_draft(text) to authenticated;

revoke all on function public.store_template_drafts(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.store_template_drafts(uuid, uuid, jsonb) to service_role;

revoke all on function public.take_template_draft_slot(uuid, uuid, int, int, int) from public, anon, authenticated;
grant execute on function public.take_template_draft_slot(uuid, uuid, int, int, int) to service_role;
revoke all on function public.settle_template_draft_cost(bigint, uuid, int) from public, anon, authenticated;
grant execute on function public.settle_template_draft_cost(bigint, uuid, int) to service_role;
