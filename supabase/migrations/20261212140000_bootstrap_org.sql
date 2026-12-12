-- Self-serve onboarding (#305): create a company for a brand-new user.
--
-- Only the server (service_role) can run this. The caller's user id comes from
-- the verified access token in the server route, never from the request body,
-- and no org id is accepted: the function can only ever CREATE a new company
-- for that user, it can never attach anyone to an existing one. No RLS policy
-- is changed.
--
-- One transaction, serialized per user with an advisory lock, and idempotent:
-- a user who already has an active membership gets that company back and
-- nothing is created (refresh, double tap, retry).
create or replace function public.bootstrap_org(
  p_user      uuid,
  p_email     text,
  p_name      text,
  p_settings  jsonb,
  p_catalog   jsonb default '[]'::jsonb,
  p_templates jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_name   text := btrim(coalesce(p_name, ''));
  v_org    uuid;
  v_email  text := lower(btrim(coalesce(p_email, '')));
begin
  if p_user is null then raise exception 'user required'; end if;
  if char_length(v_name) < 1 or char_length(v_name) > 80 then raise exception 'company name must be 1 to 80 characters'; end if;
  if char_length(v_email) > 254 then raise exception 'email too long'; end if;
  if jsonb_typeof(coalesce(p_settings, '{}'::jsonb)) <> 'object' then raise exception 'settings must be an object'; end if;
  if jsonb_typeof(coalesce(p_catalog, '[]'::jsonb)) <> 'array' or jsonb_typeof(coalesce(p_templates, '[]'::jsonb)) <> 'array' then
    raise exception 'catalog and templates must be arrays';
  end if;
  if jsonb_array_length(coalesce(p_catalog, '[]'::jsonb)) > 300 or jsonb_array_length(coalesce(p_templates, '[]'::jsonb)) > 50 then
    raise exception 'starter data too large';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('bootstrap_org:' || p_user::text, 0));

  select m.org_id into v_org
  from public.members m
  where m.user_id = p_user and m.active
  order by m.created_at
  limit 1;
  if v_org is not null then
    return jsonb_build_object('org_id', v_org, 'created', false);
  end if;

  if not exists (select 1 from auth.users where id = p_user) then raise exception 'unknown user'; end if;

  insert into public.organizations (name, settings)
  values (
    v_name,
    coalesce(p_settings, '{}'::jsonb)
      || jsonb_build_object('businessName', v_name, 'onboardedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'onboarding', jsonb_build_object('step', 1))
  )
  returning id into v_org;

  insert into public.members (org_id, user_id, role, email, active)
  values (v_org, p_user, 'owner', v_email, true);

  insert into public.catalog_items (org_id, id, data, position)
  select v_org, e.item ->> 'id', e.item, (e.ord - 1)::integer
  from jsonb_array_elements(coalesce(p_catalog, '[]'::jsonb)) with ordinality as e(item, ord)
  where e.item ->> 'id' is not null;

  insert into public.templates (org_id, id, data, position)
  select v_org, e.item ->> 'id', e.item, (e.ord - 1)::integer
  from jsonb_array_elements(coalesce(p_templates, '[]'::jsonb)) with ordinality as e(item, ord)
  where e.item ->> 'id' is not null;

  return jsonb_build_object('org_id', v_org, 'created', true);
end
$$;

revoke all on function public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.bootstrap_org(uuid, text, text, jsonb, jsonb, jsonb) to service_role;
