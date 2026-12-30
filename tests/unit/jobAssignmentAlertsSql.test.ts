// The jobs trigger records exactly one pending alert per real assignee change,
// and the claim function hands each row to one caller only.
// Skipped unless WARRANTY_TEST_DATABASE_URL is set (CI provides one).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const url = process.env.WARRANTY_TEST_DATABASE_URL
const migrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261213200000_job_assignment_alerts.sql')
const assigneeIdsMigrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261230160000_job_assignee_ids.sql')
const database = 'job_alerts_test'

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const OTHER_ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ADMIN = '11111111-1111-4111-8111-111111111111'
const TECH = '22222222-2222-4222-8222-222222222222'
const TECH2 = '33333333-3333-4333-8333-333333333333'

function withDatabase(connectionString: string, name: string) {
  const next = new URL(connectionString)
  next.pathname = `/${name}`
  return next.toString()
}

// Just enough of the real schema: auth.uid() reads a session setting, check_rev
// and touch_row behave like the real triggers.
const harness = `
create extension if not exists pgcrypto;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
grant anon, authenticated, service_role to current_user;

create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;

create type public.member_role as enum ('owner', 'admin', 'tech');
create table public.organizations (id uuid primary key, name text not null, tech_claim_enabled boolean not null default false);
create table public.members (
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'tech',
  primary key (org_id, user_id)
);
create table public.jobs (
  org_id uuid not null references public.organizations(id) on delete cascade,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  updated_by uuid default auth.uid() references auth.users(id) on delete set null,
  rev bigint not null default 0,
  scheduled_date text generated always as (data ->> 'scheduledDate') stored,
  updated_at timestamptz not null default now(),
  created_by uuid,
  primary key (org_id, id)
);
create function public.job_without_money(value jsonb) returns jsonb language sql immutable as $$ select value $$;
create function public.merge_job_private(old_data jsonb, new_data jsonb) returns jsonb language sql immutable as $$ select new_data $$;
create function public.touch_row() returns trigger language plpgsql as $$
begin new.updated_by := auth.uid(); return new; end $$;
create trigger touch before update on public.jobs for each row execute function public.touch_row();
create function public.check_rev() returns trigger language plpgsql as $$
begin
  if new.rev is distinct from old.rev then return null; end if;
  new.rev := old.rev + 1; return new;
end $$;
create trigger a0_check_rev before update on public.jobs for each row execute function public.check_rev();

insert into auth.users values ('${ADMIN}'), ('${TECH}'), ('${TECH2}');
insert into public.organizations values ('${ORG}', 'Org'), ('${OTHER_ORG}', 'Other');
insert into public.members values ('${ORG}', '${ADMIN}', 'admin'), ('${ORG}', '${TECH}', 'tech'), ('${ORG}', '${TECH2}', 'tech');
`

describe.skipIf(!url)('job assignment alerts', () => {
  const admin = new Client({ connectionString: url })
  const client = new Client({ connectionString: url ? withDatabase(url, database) : undefined })

  const as = (uid: string) => client.query(`select set_config('test.uid', $1, false)`, [uid])
  const save = (id: string, data: Record<string, unknown>, o: { deleted?: boolean, org?: string } = {}) => client.query(
    `insert into public.jobs (org_id, id, data, deleted) values ($1, $2, $3, $4)
     on conflict (org_id, id) do update set data = excluded.data, deleted = excluded.deleted`,
    [o.org ?? ORG, id, JSON.stringify(data), o.deleted ?? false],
  )
  const alerts = async (id: string) => (await client.query(
    `select assignee_id, assigned_by, status from public.job_assignment_alerts where org_id = $1 and job_id = $2 order by job_rev`, [ORG, id],
  )).rows

  beforeAll(async () => {
    await admin.connect()
    await admin.query(`drop database if exists ${database} with (force)`)
    await admin.query(`create database ${database}`)
    await client.connect()
    await client.query(harness)
    await client.query(readFileSync(migrationPath, 'utf8'))
    await client.query(readFileSync(assigneeIdsMigrationPath, 'utf8'))
  }, 30_000)

  afterAll(async () => {
    await client.end().catch(() => {})
    await admin.query(`drop database if exists ${database} with (force)`).catch(() => {})
    await admin.end().catch(() => {})
  })

  it('records one pending row for a new assignment, none for an identical re-upload', async () => {
    await as(ADMIN)
    await save('j1', { status: 'scheduled', assigneeId: TECH })
    expect(await alerts('j1')).toEqual([{ assignee_id: TECH, assigned_by: ADMIN, status: 'pending' }])
    await save('j1', { status: 'scheduled', assigneeId: TECH })
    await save('j1', { status: 'scheduled', assigneeId: TECH, notes: 'edited' })
    expect(await alerts('j1')).toHaveLength(1)
  })

  it('records a reassignment, and A -> B -> A makes a second row for A', async () => {
    await as(ADMIN)
    await save('j2', { assigneeId: TECH })
    await save('j2', { assigneeId: TECH2 })
    await save('j2', { assigneeId: TECH })
    expect((await alerts('j2')).map((r) => r.assignee_id)).toEqual([TECH, TECH2, TECH])
  })

  it('records one alert per newly added tech and none for techs already on the job', async () => {
    await as(ADMIN)
    await save('j3', { status: 'scheduled', assigneeId: TECH, assigneeIds: [TECH] })
    await save('j3', { status: 'scheduled', assigneeId: TECH, assigneeIds: [TECH, TECH2] })
    await save('j3', { status: 'scheduled', assigneeId: TECH, assigneeIds: [TECH, TECH2], notes: 'edited' })
    expect((await alerts('j3')).map((r) => r.assignee_id)).toEqual([TECH, TECH2])
  })

  it('records nothing for unassigned, self-assigned, deleted, cancelled or tech saves', async () => {
    await as(ADMIN)
    await save('u1', { assigneeId: '' })
    await save('s1', { assigneeId: ADMIN })
    await save('d1', { assigneeId: TECH }, { deleted: true })
    await save('c1', { assigneeId: TECH, status: 'cancelled' })
    await save('u2', { assigneeId: TECH })
    await save('u2', { assigneeId: '' })
    await as(TECH)
    await save('t1', { assigneeId: TECH2 })
    for (const id of ['u1', 's1', 'd1', 'c1', 't1']) expect(await alerts(id)).toEqual([])
    expect(await alerts('u2')).toHaveLength(1)
  })

  it('does not alert for jobs that were assigned before the migration', async () => {
    const { rows } = await client.query(`select count(*)::int as n from public.job_assignment_alerts where job_id = 'old'`)
    expect(rows[0].n).toBe(0)
  })

  it('claims each row once, scoped to the company', async () => {
    await as(ADMIN)
    await save('k1', { assigneeId: TECH })
    await save('k1', { assigneeId: TECH }, { org: OTHER_ORG })
    const first = await client.query(`select job_id from public.claim_job_assignment_alerts($1, 100)`, [ORG])
    expect(first.rows.map((r) => r.job_id)).toContain('k1')
    const second = await client.query(`select job_id from public.claim_job_assignment_alerts($1, 100)`, [ORG])
    expect(second.rows).toEqual([])
    const { rows } = await client.query(`select org_id, status, attempts from public.job_assignment_alerts where job_id = 'k1' order by org_id`)
    // The other company's row was not touched.
    expect(rows).toEqual([{ org_id: ORG, status: 'sending', attempts: 1 }, { org_id: OTHER_ORG, status: 'pending', attempts: 0 }])
  })

  it('takes a stuck sending row again, but not past 3 attempts', async () => {
    await client.query(`update public.job_assignment_alerts set claimed_at = now() - interval '11 minutes' where job_id = 'k1' and org_id = '${ORG}'`)
    expect((await client.query(`select 1 from public.claim_job_assignment_alerts($1, 100)`, [ORG])).rowCount).toBe(1)
    await client.query(`update public.job_assignment_alerts set claimed_at = now() - interval '11 minutes' where job_id = 'k1' and org_id = '${ORG}'`)
    expect((await client.query(`select 1 from public.claim_job_assignment_alerts($1, 100)`, [ORG])).rowCount).toBe(1)
    await client.query(`update public.job_assignment_alerts set claimed_at = now() - interval '11 minutes' where job_id = 'k1' and org_id = '${ORG}'`)
    expect((await client.query(`select 1 from public.claim_job_assignment_alerts($1, 100)`, [ORG])).rowCount).toBe(0)
  })

  it('has no client access', async () => {
    await client.query('set role authenticated')
    try {
      await expect(client.query('select * from public.job_assignment_alerts')).rejects.toThrow(/permission denied/)
      await expect(client.query(`select * from public.claim_job_assignment_alerts($1)`, [ORG])).rejects.toThrow(/permission denied/)
    } finally {
      await client.query('reset role')
    }
  })
})
