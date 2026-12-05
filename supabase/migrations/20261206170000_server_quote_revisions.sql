-- Customer-link staleness must use server-owned row revisions, not timestamps
-- supplied inside quote JSON by a device.
alter table public.quote_links add column if not exists quote_updated_at timestamptz;

-- Existing links used client timestamps. Preserve their current/stale state:
-- when the client says no edit followed Send, the current row is the baseline;
-- otherwise the link's own update time remains the older baseline.
update public.quote_links link
set quote_updated_at = case
  when quote.data ->> 'lastSentAt' is not null
   and quote.data ->> 'updatedAt' is not null
   and (quote.data ->> 'updatedAt')::timestamptz <= (quote.data ->> 'lastSentAt')::timestamptz
    then quote.updated_at
  else link.updated_at
end
from public.quotes quote
where quote.org_id = link.org_id and quote.id = link.quote_id and link.quote_updated_at is null;
