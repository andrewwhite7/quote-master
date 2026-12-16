-- Owner reports: the fields the summary needs, without signatures or costs.
--
-- Read-only. No table or policy changes. RLS is unchanged.
-- SECURITY INVOKER, so a signed-in caller still goes through RLS.
-- authenticated and anon must be an owner or admin of p_org (techs are rejected).
-- The Nuxt server uses service_role and only passes the company it already
-- verified from the caller's membership. A company id from the client is not
-- an argument the server trusts.
--
-- Drafts and deleted quotes are left out. Send time is the earliest
-- sent/emailed event. The approval total is the sold amount (not an invoice).

create or replace function public.report_quote_facts(p_org uuid)
returns table (
  id text,
  status text,
  created_at text,
  last_sent_at text,
  declined_at text,
  approved_at text,
  option_id text,
  approval_total numeric,
  options jsonb,
  first_sent_at timestamptz,
  link_expires_at timestamptz
)
language plpgsql
stable
security invoker
set search_path = public
as $$
begin
  if p_org is null then
    raise exception 'missing company' using errcode = '22023';
  end if;
  if current_user in ('authenticated', 'anon') then
    if public.my_role(p_org) is distinct from 'owner'
       and public.my_role(p_org) is distinct from 'admin' then
      raise exception 'not allowed' using errcode = '42501';
    end if;
  end if;

  return query
  select
    q.id,
    coalesce(q.status, ''),
    q.data ->> 'createdAt',
    q.data ->> 'lastSentAt',
    case
      when not (q.data ? 'declinedAt') then null
      when jsonb_typeof(q.data -> 'declinedAt') = 'null' then ''
      when jsonb_typeof(q.data -> 'declinedAt') = 'string' then q.data ->> 'declinedAt'
      else null
    end,
    case
      when jsonb_typeof(q.data -> 'approval') = 'object' then q.data #>> '{approval,at}'
      else null
    end,
    case
      when jsonb_typeof(q.data -> 'approval') = 'object' then q.data #>> '{approval,optionId}'
      else null
    end,
    case
      when jsonb_typeof(q.data -> 'approval') = 'object'
        and (q.data #>> '{approval,total}') ~ '^-?[0-9]+(\.[0-9]+)?$'
      then (q.data #>> '{approval,total}')::numeric
      else null
    end,
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', coalesce(o ->> 'id', ''),
        'tier', coalesce(o ->> 'tier', '')
      ))
      from jsonb_array_elements(
        case when jsonb_typeof(q.data -> 'options') = 'array' then q.data -> 'options' else '[]'::jsonb end
      ) o
    ), '[]'::jsonb),
    sent.first_at,
    links.expires_at
  from public.quotes q
  left join lateral (
    select min(e.at) as first_at
    from public.quote_events e
    where e.org_id = q.org_id
      and e.quote_id = q.id
      and e.type in ('sent', 'emailed')
  ) sent on true
  left join lateral (
    select l.expires_at
    from public.quote_links l
    where l.org_id = q.org_id
      and l.quote_id = q.id
    limit 1
  ) links on true
  where q.org_id = p_org
    and q.deleted = false
    and q.status is distinct from 'draft';
end
$$;

revoke all on function public.report_quote_facts(uuid) from public, anon;
grant execute on function public.report_quote_facts(uuid) to authenticated, service_role;

comment on function public.report_quote_facts(uuid) is
  'Owner/admin report facts for one company. SECURITY INVOKER. Does not change RLS.';
