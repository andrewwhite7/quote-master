import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const dir = dirname(fileURLToPath(import.meta.url))
const slice1 = readFileSync(join(dir, '../../supabase/migrations/20261222160000_customer_notifications.sql'), 'utf8')
const slice45 = readFileSync(join(dir, '../../supabase/migrations/20261222180000_job_finished_notifications.sql'), 'utf8')

it('records first completion with a jobs trigger and claims only job_finished rows', () => {
  expect(slice45).toMatch(/record_job_finished_notification/)
  expect(slice45).toMatch(/job_status_finished/)
  expect(slice45).toMatch(/completed', 'invoiced', 'paid'/)
  expect(slice45).toMatch(/historical/)
  expect(slice45).toMatch(/on conflict do nothing/)
  expect(slice45).toMatch(/claim_job_finished_notifications/)
  expect(slice45).toMatch(/kind = 'job_finished'/)
  expect(slice45).toMatch(/grant execute on function public\.claim_job_finished_notifications\(uuid, integer\) to service_role/)
  expect(slice45).not.toMatch(/review_request/)
})

const url = process.env.WARRANTY_TEST_DATABASE_URL
const database = 'job_finished_test'
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function withDatabase(connectionString: string, name: string) {
  const next = new URL(connectionString)
  next.pathname = `/${name}`
  return next.toString()
}

const harness = `
create extension if not exists pgcrypto;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
grant anon, authenticated, service_role to current_user;
create table public.organizations (id uuid primary key, name text not null);
create table public.jobs (
  org_id uuid not null references public.organizations(id) on delete cascade,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  rev bigint not null default 0,
  primary key (org_id, id)
);
create function public.check_rev() returns trigger language plpgsql as $$
begin
  if new.rev is distinct from old.rev then return null; end if;
  new.rev := old.rev + 1; return new;
end $$;
create trigger a0_check_rev before update on public.jobs for each row execute function public.check_rev();
insert into public.organizations values ('${ORG}', 'Org');
`

describe.skipIf(!url)('job finished notification trigger', () => {
  const admin = new Client({ connectionString: url })
  const client = new Client({ connectionString: url ? withDatabase(url, database) : undefined })
  const save = (id: string, data: Record<string, unknown>, o: { deleted?: boolean } = {}) => client.query(
    `insert into public.jobs (org_id, id, data, deleted) values ($1, $2, $3, $4)
     on conflict (org_id, id) do update set data = excluded.data, deleted = excluded.deleted`,
    [ORG, id, JSON.stringify(data), o.deleted ?? false],
  )
  const rows = async (id: string) => (await client.query(
    `select kind, schedule_key, status from public.customer_notifications where org_id = $1 and job_id = $2`,
    [ORG, id],
  )).rows

  beforeAll(async () => {
    await admin.connect()
    await admin.query(`drop database if exists ${database} with (force)`)
    await admin.query(`create database ${database}`)
    await client.connect()
    await client.query(harness)
    await client.query(slice1)
    await client.query(slice45)
  }, 30_000)

  afterAll(async () => {
    await client.end().catch(() => {})
    await admin.query(`drop database if exists ${database} with (force)`).catch(() => {})
    await admin.end().catch(() => {})
  })

  it('inserts one job_finished row on first completion and none on a second save', async () => {
    await save('j1', { status: 'in_progress', customer: { email: 'a@example.com' } })
    expect(await rows('j1')).toEqual([])
    await save('j1', { status: 'completed', customer: { email: 'a@example.com' } })
    expect(await rows('j1')).toEqual([{ kind: 'job_finished', schedule_key: '', status: 'pending' }])
    await save('j1', { status: 'completed', customer: { email: 'a@example.com' }, description: 'edited' })
    await save('j1', { status: 'invoiced', customer: { email: 'a@example.com' } })
    await save('j1', { status: 'paid', customer: { email: 'a@example.com' } })
    expect(await rows('j1')).toHaveLength(1)
  })

  it('records invoiced and paid as the first finished status, including insert of a completed job', async () => {
    await save('inv', { status: 'invoiced' })
    await save('paid', { status: 'paid' })
    expect(await rows('inv')).toHaveLength(1)
    expect(await rows('paid')).toHaveLength(1)
  })

  it('records nothing for deleted, cancelled, unfinished, or imported historical jobs', async () => {
    await save('del', { status: 'completed' }, { deleted: true })
    await save('can', { status: 'cancelled' })
    await save('open', { status: 'scheduled' })
    await save('hist', { status: 'completed', historical: { source: 'hcp', externalId: '9' } })
    expect(await rows('del')).toEqual([])
    expect(await rows('can')).toEqual([])
    expect(await rows('open')).toEqual([])
    expect(await rows('hist')).toEqual([])
  })

  it('claims a pending job_finished row once', async () => {
    await save('claim', { status: 'completed' })
    const first = await client.query(`select job_id from public.claim_job_finished_notifications($1, 100)`, [ORG])
    const second = await client.query(`select job_id from public.claim_job_finished_notifications($1, 100)`, [ORG])
    expect(first.rows.some((r) => r.job_id === 'claim')).toBe(true)
    expect(second.rows.some((r) => r.job_id === 'claim')).toBe(false)
  })
})
