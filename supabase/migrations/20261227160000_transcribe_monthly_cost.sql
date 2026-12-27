-- Monthly transcription usage and cost per company (issue #326). Dictation
-- goes through the platform OpenAI account. The first $5 per company per
-- calendar month (UTC) is included. Cost beyond that is billed to the company
-- as a Stripe invoice item by the monthly cron. Rows hold totals only: never
-- audio or text. Service role only (no policies, RLS on).

create table public.transcribe_monthly (
  org_id uuid not null,
  month date not null,                              -- first day of the month, UTC
  requests int not null default 0,
  seconds numeric(12,2) not null default 0,
  cost_usd numeric(12,6) not null default 0,        -- estimated provider cost
  overage_billed_cents int,                         -- set once the overage is on a Stripe invoice item
  overage_billed_at timestamptz,
  primary key (org_id, month)
);
alter table public.transcribe_monthly enable row level security;

create function public.record_transcribe_usage(p_org uuid, p_seconds numeric, p_cost_usd numeric)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.transcribe_monthly (org_id, month, requests, seconds, cost_usd)
  values (p_org, date_trunc('month', now() at time zone 'utc')::date, 1, p_seconds, p_cost_usd)
  on conflict (org_id, month) do update
    set requests = public.transcribe_monthly.requests + 1,
        seconds = public.transcribe_monthly.seconds + excluded.seconds,
        cost_usd = public.transcribe_monthly.cost_usd + excluded.cost_usd;
$$;
revoke all on function public.record_transcribe_usage(uuid, numeric, numeric) from public, anon, authenticated;
grant execute on function public.record_transcribe_usage(uuid, numeric, numeric) to service_role;
