// keep_follow_up on a scratch Postgres: a stale upload cannot wipe a mark,
// an explicit null can, and a member of one company cannot read or change
// another company's quote. Runs in unit tests (PGlite). Nothing here touches
// a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const ownerA = '55555555-5555-4555-8555-555555555555'
const ownerB = '66666666-6666-4666-8666-666666666666'

const marked = {
  status: 'sent',
  lastSentAt: '2026-12-01T00:00:00.000Z',
  followedUpAt: '2026-12-10T00:00:00.000Z',
  snoozeUntil: '2026-12-20T00:00:00.000Z',
  lostAt: '2026-12-12T00:00:00.000Z',
}

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema if not exists auth;
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    grant anon to current_user;

    create table public.organizations (
      id uuid primary key,
      name text not null
    );
    create table public.members (
      org_id uuid not null,
      user_id uuid not null,
      role text not null,
      active boolean not null default true,
      primary key (org_id, user_id)
    );
    create function public.my_role(org uuid)
    returns text
    language sql stable security definer
    set search_path = public
    as $$
      select role from public.members
      where org_id = org and user_id = auth.uid() and active
    $$;

    create table public.quotes (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      primary key (org_id, id)
    );
    alter table public.quotes enable row level security;
    create policy "members read quotes" on public.quotes
      for select to authenticated using (public.my_role(org_id) is not null);
    create policy "members edit quotes" on public.quotes
      for update to authenticated
      using (public.my_role(org_id) is not null)
      with check (public.my_role(org_id) is not null);

    insert into public.organizations (id, name) values ('${orgA}', 'Company A'), ('${orgB}', 'Company B');
    insert into public.members (org_id, user_id, role) values
      ('${orgA}', '${ownerA}', 'owner'),
      ('${orgB}', '${ownerB}', 'owner');
  `)
  await db.exec(readFileSync('supabase/migrations/20261216190000_quote_follow_up.sql', 'utf8'))
  await db.exec('grant select, update on public.quotes to authenticated; grant select on public.members to authenticated;')
}, 30000)

afterAll(async () => {
  await db.close()
})

beforeEach(async () => {
  await db.exec('reset role')
  await db.exec('delete from public.quotes')
  await db.query('insert into public.quotes (org_id, id, data) values ($1, $2, $3::jsonb), ($4, $2, $5::jsonb)', [
    orgA, 'q1', JSON.stringify(marked), orgB, JSON.stringify({ ...marked, customer: 'Other company' }),
  ])
})

async function asUser(id: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec('set role authenticated')
}

async function dataOf(org: string) {
  const result = await db.query<{ data: typeof marked & { customer?: string } }>(
    'select data from public.quotes where org_id = $1 and id = $2',
    [org, 'q1'],
  )
  return result.rows[0]?.data
}

it('keeps a mark when an upload omits the key, and clears it on an explicit null', async () => {
  await db.query(`update public.quotes set data = data - 'followedUpAt' - 'snoozeUntil' where org_id = $1 and id = 'q1'`, [orgA])
  const kept = await dataOf(orgA)
  expect(kept?.followedUpAt).toBe(marked.followedUpAt)
  expect(kept?.snoozeUntil).toBe(marked.snoozeUntil)
  expect(kept?.lostAt).toBe(marked.lostAt)

  await db.query(`update public.quotes set data = jsonb_set(data, '{lostAt}', 'null'::jsonb) where org_id = $1 and id = 'q1'`, [orgA])
  expect((await dataOf(orgA))?.lostAt).toBeNull()
  expect((await dataOf(orgA))?.followedUpAt).toBe(marked.followedUpAt)
})

it('drops the marks once the quote is approved', async () => {
  await db.query(
    `update public.quotes set data = data || '{"approval":{"optionId":"good"}}'::jsonb where org_id = $1 and id = 'q1'`,
    [orgA],
  )
  const row = await dataOf(orgA)
  expect(row?.followedUpAt).toBeUndefined()
  expect(row?.snoozeUntil).toBeUndefined()
  expect(row?.lostAt).toBeUndefined()
  expect(row && 'approval' in row).toBe(true)
})

it('a member cannot read or change the same quote id in another company', async () => {
  await asUser(ownerA)
  const seen = await db.query<{ org_id: string, id: string }>('select org_id, id from public.quotes')
  expect(seen.rows).toEqual([{ org_id: orgA, id: 'q1' }])

  const changed = await db.query<{ id: string }>(
    `update public.quotes set data = data || '{"lostAt":"stolen"}'::jsonb where org_id = $1 and id = 'q1' returning id`,
    [orgB],
  )
  expect(changed.rows).toEqual([])

  await db.exec('reset role')
  const other = await dataOf(orgB)
  expect(other?.lostAt).toBe(marked.lostAt)
  expect(other?.followedUpAt).toBe(marked.followedUpAt)
  expect(other?.customer).toBe('Other company')
  expect((await dataOf(orgA))?.lostAt).toBe(marked.lostAt)
})
