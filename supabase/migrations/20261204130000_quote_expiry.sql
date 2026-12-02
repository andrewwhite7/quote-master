-- Quote expiry: sent links stop accepting approvals after the quote's
-- "valid for N days" (measured from the quote's issue date, same as the date
-- printed on the quote). Existing approvals are never affected.
alter table public.quote_links add column expires_at timestamptz;

update public.quote_links
set expires_at = (snapshot ->> 'd')::timestamptz
  + make_interval(days => greatest(1, least(365, coalesce((snapshot -> 'b' ->> 'validDays')::int, 30))))
where expires_at is null
  and snapshot ->> 'd' ~ '^\d{4}-\d{2}-\d{2}T';

create index quote_links_expiry_idx on public.quote_links (expires_at);
