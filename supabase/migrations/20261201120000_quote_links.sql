-- Saved customer links, "viewed" tracking, and the approval record.
--
-- A link is a short random token (/s/<token>) pointing at a snapshot of the
-- quote as it was last sent: no costs, no internal notes. Customers never
-- touch these tables directly; the server reads/writes them with the secret
-- key after validating the request. Team members can read their own.

create table public.quote_links (
  token           text primary key,
  org_id          uuid not null references public.organizations(id) on delete cascade,
  quote_id        text not null,
  snapshot        jsonb not null,
  -- SHA-256 of the snapshot: proves exactly which version a customer signed.
  snapshot_hash   text not null,
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  revoked         boolean not null default false,
  view_count      integer not null default 0,
  first_viewed_at timestamptz,
  last_viewed_at  timestamptz,
  unique (org_id, quote_id)
);

-- Append-only history: sent, viewed, approved. The approved event is the
-- e-signature audit record (who, when, IP, device, consent, version hash).
create table public.quote_events (
  id         bigint generated always as identity primary key,
  org_id     uuid not null references public.organizations(id) on delete cascade,
  quote_id   text not null,
  token      text,
  type       text not null check (type in ('sent', 'viewed', 'approved')),
  at         timestamptz not null default now(),
  ip         text,
  user_agent text,
  detail     jsonb not null default '{}'::jsonb
);
create index quote_events_quote_idx on public.quote_events (org_id, quote_id, at);

-- Shown on the quote in the app ("Viewed 3× · 6:42 PM"). Kept outside `data`
-- so a device uploading its copy of the quote can never overwrite them.
alter table public.quotes
  add column view_count     integer not null default 0,
  add column last_viewed_at timestamptz;

-- An approval can't be erased by a device that hadn't seen it yet: if an
-- update would drop it, keep the approval and the approved status.
create function public.keep_approval()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.data ? 'approval' and jsonb_typeof(old.data -> 'approval') = 'object'
     and (not (new.data ? 'approval') or jsonb_typeof(new.data -> 'approval') <> 'object') then
    new.data := jsonb_set(new.data, '{approval}', old.data -> 'approval');
    if old.data ->> 'status' = 'approved' then
      new.data := jsonb_set(new.data, '{status}', '"approved"');
    end if;
  end if;
  return new;
end
$$;
-- Postgres fires BEFORE triggers in name order; "a_" makes this run first.
create trigger a_keep_approval before update on public.quotes
  for each row execute function public.keep_approval();

alter table public.quote_links  enable row level security;
alter table public.quote_events enable row level security;

create policy "members read their links" on public.quote_links
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "members read their quote history" on public.quote_events
  for select to authenticated using (public.my_role(org_id) is not null);

-- Writes only through the server.
revoke insert, update, delete on public.quote_links, public.quote_events from anon, authenticated;
revoke all on public.quote_links, public.quote_events from anon;
