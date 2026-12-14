-- Rate limit for POST /api/transcribe (dictation, issue #323). The app runs
-- serverless, so the counter lives in the database. Rows hold only who and
-- when: never audio or text. Service role only (no policies, RLS on).

create table public.transcribe_usage (
  id bigint generated always as identity primary key,
  org_id uuid not null,
  user_id uuid not null,
  used_at timestamptz not null default now()
);
create index transcribe_usage_user_time on public.transcribe_usage (user_id, used_at desc);
create index transcribe_usage_org_time on public.transcribe_usage (org_id, used_at desc);
alter table public.transcribe_usage enable row level security;

-- Records one use and returns true, or returns false when the user or the
-- company already used p_limit (the company gets 3x the per-user allowance)
-- in the last p_window_minutes. The advisory lock makes check-and-insert atomic.
create function public.take_transcribe_slot(p_org uuid, p_user uuid, p_limit int, p_window_minutes int)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  since timestamptz := now() - make_interval(mins => p_window_minutes);
  by_user int;
  by_org int;
begin
  perform pg_advisory_xact_lock(hashtextextended('transcribe:' || p_org::text, 0));
  delete from public.transcribe_usage where used_at < now() - interval '1 day';
  select count(*) into by_user from public.transcribe_usage where user_id = p_user and used_at >= since;
  select count(*) into by_org from public.transcribe_usage where org_id = p_org and used_at >= since;
  if by_user >= p_limit or by_org >= p_limit * 3 then return false; end if;
  insert into public.transcribe_usage (org_id, user_id) values (p_org, p_user);
  return true;
end;
$$;
revoke all on function public.take_transcribe_slot(uuid, uuid, int, int) from public, anon, authenticated;
grant execute on function public.take_transcribe_slot(uuid, uuid, int, int) to service_role;
