-- Only newly bootstrapped companies qualify. Keep eligibility outside editable settings.
create table public.owner_welcomes (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  claimed_at timestamptz,
  last_attempt_at timestamptz,
  sent_at timestamptz
);
alter table public.owner_welcomes enable row level security;
revoke all on public.owner_welcomes from public, anon, authenticated;
grant select, insert, update on public.owner_welcomes to service_role;

create function public.bootstrap_org_with_welcome(
  p_user uuid, p_email text, p_name text, p_settings jsonb, p_catalog jsonb, p_templates jsonb
) returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  result jsonb;
begin
  result := public.bootstrap_org(p_user, p_email, p_name, p_settings, p_catalog, p_templates);
  if (result->>'created')::boolean then
    insert into public.owner_welcomes(org_id, owner_id)
    values ((result->>'org_id')::uuid, p_user);
  end if;
  return result;
end
$$;

-- Serialize finishes. Allow recovery from a lost response only within Resend's
-- 24h idempotency window, using the original claim time and the same key.
create function public.claim_owner_welcome(p_org uuid, p_user uuid)
returns boolean language sql security invoker set search_path = public as $$
  with claimed as (
    update public.owner_welcomes w
    set claimed_at = coalesce(w.claimed_at, now()), last_attempt_at = now()
    from public.organizations o
    where w.org_id = p_org and w.owner_id = p_user and o.id = w.org_id
      and not o.qa_sandbox and o.settings #> '{onboarding,finished}' = 'true'::jsonb
      and w.sent_at is null
      and (w.last_attempt_at is null or w.last_attempt_at < now() - interval '1 minute')
      and (w.claimed_at is null or w.claimed_at > now() - interval '23 hours')
      and exists (select 1 from public.members m where m.org_id = p_org
                  and m.user_id = p_user and m.active and m.role = 'owner')
    returning 1
  ) select exists(select from claimed)
$$;
revoke all on function public.bootstrap_org_with_welcome(uuid,text,text,jsonb,jsonb,jsonb), public.claim_owner_welcome(uuid,uuid) from public, anon, authenticated;
grant execute on function public.bootstrap_org_with_welcome(uuid,text,text,jsonb,jsonb,jsonb), public.claim_owner_welcome(uuid,uuid) to service_role;
