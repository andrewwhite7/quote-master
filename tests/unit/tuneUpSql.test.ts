// tune_up_marks RLS on a scratch Postgres: a second company cannot read or
// mark another company's rows, and a tech cannot read or write them.
// Runs in unit tests (PGlite). Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const ownerA = '55555555-5555-4555-8555-555555555555'
const ownerB = '66666666-6666-4666-8666-666666666666'
const techA = '77777777-7777-4777-8777-777777777777'

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key);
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

    insert into public.organizations (id, name) values ('${orgA}', 'Company A'), ('${orgB}', 'Company B');
    insert into auth.users (id) values ('${ownerA}'), ('${ownerB}'), ('${techA}');
    insert into public.members (org_id, user_id, role) values
      ('${orgA}', '${ownerA}', 'owner'),
      ('${orgB}', '${ownerB}', 'owner'),
      ('${orgA}', '${techA}', 'tech');
  `)
  await db.exec(readFileSync('supabase/migrations/20261219050000_tune_up_list.sql', 'utf8'))
  await db.exec('grant select on public.members to authenticated;')
}, 30000)

afterAll(async () => {
  await db.close()
})

beforeEach(async () => {
  await db.exec('reset role')
  await db.exec('delete from public.tune_up_marks')
  await db.query(
    `insert into public.tune_up_marks (org_id, id, customer_id, status, cycle_key)
     values ($1, 'c:cust-a', 'cust-a', 'skip', 'job-a|2025-12-01|'),
            ($2, 'c:cust-a', 'cust-a', 'booked', 'job-b|2025-12-01|')`,
    [orgA, orgB],
  )
})

async function asUser(id: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec('set role authenticated')
}

it('lets a company owner read and mark only that company', async () => {
  await asUser(ownerA)
  const seen = await db.query<{ org_id: string, status: string }>('select org_id, status from public.tune_up_marks')
  expect(seen.rows).toEqual([{ org_id: orgA, status: 'skip' }])

  const updated = await db.query(
    `update public.tune_up_marks set status = 'contacted' where org_id = $1 and id = 'c:cust-a' returning status`,
    [orgA],
  )
  expect(updated.rows).toEqual([{ status: 'contacted' }])
})

it('a second company cannot read or mark another company\'s rows', async () => {
  await asUser(ownerB)
  const seen = await db.query<{ org_id: string }>('select org_id from public.tune_up_marks')
  expect(seen.rows).toEqual([{ org_id: orgB }])

  const stolen = await db.query(
    `update public.tune_up_marks set status = 'contacted' where org_id = $1 and id = 'c:cust-a' returning id`,
    [orgA],
  )
  expect(stolen.rows).toEqual([])

  const inserted = await db.query(
    `insert into public.tune_up_marks (org_id, id, status, cycle_key)
     values ($1, 'c:stolen', 'skip', 'x') returning id`,
    [orgA],
  ).catch((error: { message?: string }) => error)
  expect(inserted).toMatchObject({ message: expect.stringMatching(/row-level security|policy/i) })

  await db.exec('reset role')
  const kept = await db.query<{ status: string }>(
    `select status from public.tune_up_marks where org_id = $1 and id = 'c:cust-a'`,
    [orgA],
  )
  expect(kept.rows).toEqual([{ status: 'skip' }])
})

it('a tech cannot read or mark tune-up rows', async () => {
  await asUser(techA)
  const seen = await db.query('select id from public.tune_up_marks')
  expect(seen.rows).toEqual([])
  const changed = await db.query(
    `update public.tune_up_marks set status = 'booked' where org_id = $1 returning id`,
    [orgA],
  )
  expect(changed.rows).toEqual([])
})
