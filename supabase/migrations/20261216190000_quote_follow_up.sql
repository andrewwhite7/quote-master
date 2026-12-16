-- Needs follow-up (#436).
--
-- The marks live in the quote's data (followedUpAt, snoozeUntil, lostAt) so
-- they sync with the quote. An older device that uploads a copy without
-- these keys must not wipe them. Same rule as declinedAt: omitting the key
-- keeps the stored value; an explicit null clears it. A signed approval
-- ends the chase and drops the marks.
--
-- No new table and no new column. Quotes already have row level security:
-- a member only reads and writes quotes in a company they belong to.
-- This migration does not change those policies and does not grant anon anything.

create or replace function public.keep_follow_up()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.data is null then
    return new;
  end if;

  if jsonb_typeof(new.data -> 'approval') = 'object' then
    new.data := new.data - 'followedUpAt' - 'snoozeUntil' - 'lostAt';
    return new;
  end if;

  if jsonb_typeof(old.data -> 'followedUpAt') = 'string' and not (new.data ? 'followedUpAt') then
    new.data := jsonb_set(new.data, '{followedUpAt}', old.data -> 'followedUpAt');
  end if;
  if jsonb_typeof(old.data -> 'snoozeUntil') = 'string' and not (new.data ? 'snoozeUntil') then
    new.data := jsonb_set(new.data, '{snoozeUntil}', old.data -> 'snoozeUntil');
  end if;
  if jsonb_typeof(old.data -> 'lostAt') = 'string' and not (new.data ? 'lostAt') then
    new.data := jsonb_set(new.data, '{lostAt}', old.data -> 'lostAt');
  end if;
  return new;
end
$$;

drop trigger if exists c_keep_follow_up on public.quotes;
create trigger c_keep_follow_up before update on public.quotes
  for each row execute function public.keep_follow_up();

revoke all on function public.keep_follow_up() from public, anon;
grant execute on function public.keep_follow_up() to authenticated;
