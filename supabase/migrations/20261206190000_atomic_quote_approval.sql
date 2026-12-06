-- First signature wins atomically. The quote update, automatic job trigger,
-- and append-only approval event commit together, so concurrent requests
-- cannot replace a signed approval or create duplicate audit records.
create or replace function public.approve_quote_once(
  p_org_id uuid,
  p_quote_id text,
  p_token text,
  p_approval jsonb,
  p_add_on_ids jsonb,
  p_ip text,
  p_user_agent text,
  p_detail jsonb
)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  changed integer;
begin
  update public.quotes quote
  set data = (
    jsonb_set(
      jsonb_set(
        jsonb_set(quote.data, '{status}', '"approved"'),
        '{approval}', p_approval
      ),
      '{addOns}',
      coalesce((
        select jsonb_agg(addon || jsonb_build_object('selected', coalesce(p_add_on_ids, '[]'::jsonb) ? (addon ->> 'id')))
        from jsonb_array_elements(coalesce(quote.data -> 'addOns', '[]'::jsonb)) addon
      ), '[]'::jsonb)
    ) - 'declinedAt'
  )
  where quote.org_id = p_org_id
    and quote.id = p_quote_id
    and not quote.deleted
    and coalesce(jsonb_typeof(quote.data -> 'approval'), 'null') <> 'object'
    and coalesce(quote.data ->> 'status', '') <> 'declined'
    and exists (
      select 1 from public.quote_links link
      where link.token = p_token and link.org_id = p_org_id and link.quote_id = p_quote_id and not link.revoked
    );
  get diagnostics changed = row_count;
  if changed = 0 then return false; end if;

  insert into public.quote_events (org_id, quote_id, token, type, ip, user_agent, detail)
  values (p_org_id, p_quote_id, p_token, 'approved', p_ip, p_user_agent, coalesce(p_detail, '{}'::jsonb));
  return true;
end
$$;

revoke execute on function public.approve_quote_once(uuid, text, text, jsonb, jsonb, text, text, jsonb) from public, anon, authenticated;
