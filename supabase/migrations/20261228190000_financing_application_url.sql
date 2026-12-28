-- Per-company financing application URL lives in organizations.settings JSON,
-- the same place as showFinancing / financingApr (PR #525). This trigger is
-- the write-time server check: owners save settings straight to Postgres, so
-- a crafted client must not persist http://, javascript:, data:, or junk.
-- Invalid or empty values become ''. Safe to re-run.

create or replace function public.https_financing_application_url(raw text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  trimmed text;
begin
  if raw is null then
    return '';
  end if;
  trimmed := btrim(raw);
  if trimmed = '' then
    return '';
  end if;
  if length(trimmed) > 2000 then
    return '';
  end if;
  -- Require the https:// prefix, a hostname, and no raw whitespace.
  if trimmed !~* '^https://[^/?#[:space:]]+[^[:space:]]*$' then
    return '';
  end if;
  if trimmed ~* '^(javascript|data|http):' then
    return '';
  end if;
  return trimmed;
end
$$;

create or replace function public.guard_financing_application_url()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  cleaned text;
begin
  if new.settings is null then
    return new;
  end if;
  if jsonb_typeof(new.settings) <> 'object' then
    return new;
  end if;
  if not (new.settings ? 'financingApplicationUrl') then
    return new;
  end if;
  cleaned := public.https_financing_application_url(new.settings->>'financingApplicationUrl');
  new.settings := jsonb_set(new.settings, '{financingApplicationUrl}', to_jsonb(cleaned), true);
  return new;
end
$$;

drop trigger if exists a_guard_financing_application_url on public.organizations;
create trigger a_guard_financing_application_url
  before insert or update on public.organizations
  for each row execute function public.guard_financing_application_url();
