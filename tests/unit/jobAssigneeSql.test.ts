// Multi-assignee job access on a scratch Postgres (PGlite). An unassigned
// tech is refused, each assigned tech can read and write, and another
// company never sees the row. Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const tech1 = '33333333-3333-4333-8333-333333333333'
const tech2 = '44444444-4444-4444-8444-444444444444'
const tech3 = '55555555-5555-4555-8555-555555555555'
const outsider = '66666666-6666-4666-8666-666666666666'
const owner = '77777777-7777-4777-8777-777777777777'

const job = {
  status: 'scheduled',
  assigneeId: tech1,
  assigneeName: 'Tech One',
  assigneeIds: [tech1, tech2],
  assigneeNames: ['Tech One', 'Tech Two'],
  scheduledDate: '2026-12-30',
  items: [{ name: 'Spring', price: 180, cost: 40 }],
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
    do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    grant anon to current_user;

    create table public.organizations (
      id uuid primary key,
      name text not null,
      tech_claim_enabled boolean not null default false
    );
    create table public.members (
      org_id uuid not null,
      user_id uuid not null,
      role text not null,
      active boolean not null default true,
      display_name text not null default '',
      primary key (org_id, user_id)
    );
    create function public.my_role(org uuid)
    returns text language sql stable security definer set search_path = public as $$
      select role from public.members where org_id = org and user_id = auth.uid() and active
    $$;
    create table public.jobs (
      org_id uuid not null,
      id text not null,
      data jsonb not null,
      deleted boolean not null default false,
      scheduled_date text generated always as (data ->> 'scheduledDate') stored,
      updated_at timestamptz not null default now(),
      created_by uuid,
      updated_by uuid,
      rev bigint not null default 0,
      primary key (org_id, id)
    );
    create function public.job_without_money(value jsonb) returns jsonb
    language sql immutable as $$ select coalesce(value, '{}'::jsonb) - 'invoiceId' $$;
    create function public.merge_job_private(old_data jsonb, new_data jsonb) returns jsonb
    language sql immutable as $$ select new_data $$;
    create table public.job_assignment_alerts (
      org_id uuid not null,
      job_id text not null,
      job_rev bigint not null,
      assignee_id text not null,
      assigned_by uuid,
      status text not null default 'pending',
      attempts integer not null default 0,
      created_at timestamptz not null default now(),
      claimed_at timestamptz,
      sent_at timestamptz,
      primary key (org_id, job_id, job_rev)
    );
    create table public.owner_alerts (
      org_id uuid not null,
      kind text not null,
      channel text not null,
      source_id text not null,
      claimed_at timestamptz not null default now(),
      outcome text not null default 'pending',
      primary key (org_id, kind, channel, source_id)
    );

    insert into public.organizations (id, name) values ('${orgA}', 'A'), ('${orgB}', 'B');
    insert into public.members (org_id, user_id, role, display_name) values
      ('${orgA}', '${owner}', 'owner', 'Owner'),
      ('${orgA}', '${tech1}', 'tech', 'Tech One'),
      ('${orgA}', '${tech2}', 'tech', 'Tech Two'),
      ('${orgA}', '${tech3}', 'tech', 'Tech Three'),
      ('${orgB}', '${outsider}', 'tech', 'Other');
    insert into public.jobs (org_id, id, data) values
      ('${orgA}', 'job-pair', '${JSON.stringify(job)}'::jsonb),
      ('${orgA}', 'job-old', '${JSON.stringify({ ...job, assigneeIds: undefined, assigneeNames: undefined, assigneeId: tech1 })}'::jsonb),
      ('${orgB}', 'job-pair', '${JSON.stringify({ ...job, assigneeIds: [outsider], assigneeId: outsider })}'::jsonb);
  `)
  await db.exec(readFileSync('supabase/migrations/20261230160000_job_assignee_ids.sql', 'utf8'))
  await db.exec('grant select on public.jobs, public.members, public.organizations to authenticated;')
}, 30000)

afterAll(async () => {
  await db.close()
})

async function asUser(id: string) {
  await db.exec(`reset role`)
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
  await db.exec(`set role authenticated`)
}

it('lets each assigned tech read the job and hides it from an unassigned tech', async () => {
  await asUser(tech1)
  const one = await db.query(`select id from public.tech_job_rows($1)`, [orgA])
  expect(one.rows.map((r: { id: string }) => r.id).sort()).toEqual(['job-old', 'job-pair'])

  await asUser(tech2)
  const two = await db.query(`select id from public.tech_job_rows($1)`, [orgA])
  expect(two.rows.map((r: { id: string }) => r.id)).toEqual(['job-pair'])

  await asUser(tech3)
  const three = await db.query(`select id from public.tech_job_rows($1)`, [orgA])
  expect(three.rows).toEqual([])
})

it('refuses an unassigned tech write with 42501 and leaves the row unchanged', async () => {
  await asUser(tech3)
  await expect(db.query(
    `select * from public.tech_upsert_job($1, 'job-pair', $2::jsonb, 0)`,
    [orgA, JSON.stringify({ ...job, status: 'in_progress', assigneeIds: [tech3], assigneeId: tech3 })],
  )).rejects.toThrow(/not assigned to this job|42501/)
  await db.exec('reset role')
  const row = await db.query<{ status: string }>(`select data ->> 'status' as status from public.jobs where org_id = $1 and id = 'job-pair'`, [orgA])
  expect(row.rows[0]?.status).toBe('scheduled')
})

it('lets the second assigned tech update job status', async () => {
  await asUser(tech2)
  const saved = await db.query(
    `select * from public.tech_upsert_job($1, 'job-pair', $2::jsonb, 0)`,
    [orgA, JSON.stringify({ ...job, status: 'in_progress' })],
  )
  expect(saved.rows).toHaveLength(1)
})

it('never returns another company job, even with the same job id', async () => {
  await asUser(tech1)
  await expect(db.query(`select id from public.tech_job_rows($1)`, [orgB])).rejects.toThrow(/not authorized|42501/)
  await asUser(outsider)
  const other = await db.query(`select id from public.tech_job_rows($1)`, [orgB])
  expect(other.rows.map((r: { id: string }) => r.id)).toEqual(['job-pair'])
  await expect(db.query(`select id from public.tech_job_rows($1)`, [orgA])).rejects.toThrow(/not authorized|42501/)
})
