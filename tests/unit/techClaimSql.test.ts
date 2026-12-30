// claim_open_job on a scratch Postgres: the switch, the second claim, and
// another company. Runs in unit tests (PGlite). Nothing here touches a remote database.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const orgA = '11111111-1111-4111-8111-111111111111'
const orgB = '22222222-2222-4222-8222-222222222222'
const tech1 = '33333333-3333-4333-8333-333333333333'
const tech2 = '44444444-4444-4444-8444-444444444444'
const owner = '55555555-5555-4555-8555-555555555555'

const openJob = {
  status: 'scheduled',
  assigneeId: '',
  assigneeName: '',
  scheduledDate: '2026-12-16',
  arrivalWindow: '8–10 AM',
  customer: { name: 'Pat' },
  serviceAddress: '1 Main',
  description: 'Springs',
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
      settings jsonb not null default '{}'::jsonb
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
    returns text
    language sql stable security definer
    set search_path = public
    as $$
      select role from public.members
      where org_id = org and user_id = auth.uid() and active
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

    create function public.job_without_money(value jsonb)
    returns jsonb
    language plpgsql immutable
    set search_path = public
    as $$
    declare
      clean jsonb := coalesce(value, '{}'::jsonb) - 'invoiceId' - 'cost';
      item jsonb;
      items jsonb := '[]'::jsonb;
    begin
      for item in select entry.item_data from jsonb_array_elements(coalesce(clean -> 'items', '[]'::jsonb)) as entry(item_data) loop
        items := items || jsonb_build_array((item - 'cost') || jsonb_build_object('price', 0));
      end loop;
      return jsonb_set(clean, '{items}', items);
    end
    $$;

    create table public.owner_alerts (
      org_id uuid not null,
      kind text not null check (kind in ('signup', 'payment')),
      channel text not null check (channel in ('email', 'sms')),
      source_id text not null,
      claimed_at timestamptz not null default now(),
      outcome text not null default 'pending',
      primary key (org_id, kind, channel)
    );

    insert into public.organizations (id, name) values ('${orgA}', 'Company A'), ('${orgB}', 'Company B');
    insert into public.members (org_id, user_id, role, display_name) values
      ('${orgA}', '${owner}', 'owner', 'Owner'),
      ('${orgA}', '${tech1}', 'tech', 'Tech One'),
      ('${orgA}', '${tech2}', 'tech', 'Tech Two');
    insert into public.jobs (org_id, id, data) values
      ('${orgA}', 'job-1', '${JSON.stringify(openJob)}'::jsonb),
      ('${orgA}', 'job-done', '${JSON.stringify({ ...openJob, status: 'paid' })}'::jsonb),
      ('${orgB}', 'job-b', '${JSON.stringify(openJob)}'::jsonb),
      ('${orgB}', 'job-1', '${JSON.stringify({ ...openJob, customer: { name: 'Other company' } })}'::jsonb);
  `)
  await db.exec(readFileSync('supabase/migrations/20261216120000_tech_claim.sql', 'utf8'))
  await db.exec(readFileSync('supabase/migrations/20261230160000_job_assignee_ids.sql', 'utf8'))
  await db.exec('grant select, update on public.organizations to authenticated; grant select on public.jobs, public.members to authenticated;')
}, 30000)

afterAll(async () => {
  await db.close()
})

beforeEach(async () => {
  await db.exec('reset role')
  await db.exec(`update public.organizations set tech_claim_enabled = false`)
  await db.exec(`update public.jobs set data = data || '{"assigneeId":"","assigneeName":"","assigneeIds":[],"assigneeNames":[]}'::jsonb`)
  await db.exec('set role authenticated')
})

async function asUser(id: string) {
  await db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`)
}

async function assignee(org: string, id: string) {
  const result = await db.query<{ assignee: string | null }>(
    `select data ->> 'assigneeId' as assignee from public.jobs where org_id = $1 and id = $2`,
    [org, id],
  )
  return result.rows[0]?.assignee ?? null
}

async function flag(org: string) {
  const result = await db.query<{ tech_claim_enabled: boolean }>(
    'select tech_claim_enabled from public.organizations where id = $1',
    [org],
  )
  return result.rows[0]!.tech_claim_enabled
}

it('refuses a claim while the switch is off and leaves the job unassigned', async () => {
  await asUser(tech1)
  await expect(db.query('select public.claim_open_job($1, $2)', [orgA, 'job-1'])).rejects.toThrow(/claiming is off/)
  expect(await assignee(orgA, 'job-1')).toBe('')
  expect(await flag(orgA)).toBe(false)
})

it('lets the first tech claim and refuses the second', async () => {
  await asUser(owner)
  await db.query('select public.set_tech_claim_enabled($1, true)', [orgA])
  await asUser(tech1)
  const won = await db.query<{ job: { assigneeId: string, items: { price: number, cost?: number }[] } }>(
    'select public.claim_open_job($1, $2) as job',
    [orgA, 'job-1'],
  )
  expect(won.rows[0]!.job.assigneeId).toBe(tech1)
  expect(won.rows[0]!.job.items[0]!.price).toBe(0)
  expect(won.rows[0]!.job.items[0]!.cost).toBeUndefined()
  expect(JSON.stringify(won.rows[0]!.job)).not.toMatch(/180|"cost"/)

  await asUser(tech2)
  await expect(db.query('select public.claim_open_job($1, $2)', [orgA, 'job-1'])).rejects.toThrow(/Someone already grabbed this job/)
  expect(await assignee(orgA, 'job-1')).toBe(tech1)
})

it('refuses a claim for another company', async () => {
  await db.exec('reset role')
  await db.query('update public.organizations set tech_claim_enabled = true where id = $1', [orgB])
  await db.exec('set role authenticated')
  await asUser(owner)
  await expect(db.query('select public.set_tech_claim_enabled($1, true)', [orgB])).rejects.toThrow(/not authorized/)
  await asUser(tech1)
  await expect(db.query('select public.claim_open_job($1, $2)', [orgB, 'job-b'])).rejects.toThrow(/not authorized/)
  await expect(db.query('select public.claim_open_job($1, $2)', [orgB, 'job-1'])).rejects.toThrow(/not authorized/)
  expect(await assignee(orgB, 'job-b')).toBe('')
  expect(await assignee(orgB, 'job-1')).toBe('')
  const listed = db.query('select * from public.list_open_jobs($1)', [orgB])
  await expect(listed).rejects.toThrow(/not authorized/)
})

it('does not let a tech turn the switch on', async () => {
  await asUser(tech1)
  await expect(db.query('select public.set_tech_claim_enabled($1, true)', [orgA])).rejects.toThrow(/not authorized/)
  await expect(db.exec(`update public.organizations set tech_claim_enabled = true where id = '${orgA}'`)).rejects.toThrow(/not authorized/)
  expect(await flag(orgA)).toBe(false)

  await asUser(owner)
  expect(await db.query('select public.set_tech_claim_enabled($1, true) as on', [orgA])).toBeTruthy()
  expect(await flag(orgA)).toBe(true)
  await asUser(tech1)
  await expect(db.query('select public.set_tech_claim_enabled($1, false)', [orgA])).rejects.toThrow(/not authorized/)
  expect(await flag(orgA)).toBe(true)
})

it('lists open jobs only for a tech in that company, and only when the switch is on', async () => {
  await asUser(tech1)
  const hidden = await db.query('select * from public.list_open_jobs($1)', [orgA])
  expect(hidden.rows).toEqual([])
  await asUser(owner)
  await db.query('select public.set_tech_claim_enabled($1, true)', [orgA])
  await asUser(tech1)
  const rows = await db.query<{ id: string, data: { items: { price: number, cost?: number }[], status: string } }>(
    'select * from public.list_open_jobs($1)',
    [orgA],
  )
  const ids = rows.rows.map((row) => row.id).sort()
  expect(ids).toEqual(['job-1'])
  expect(rows.rows[0]!.data.items[0]!.price).toBe(0)
  expect(rows.rows[0]!.data.items[0]!.cost).toBeUndefined()
  await asUser(tech1)
  await expect(db.query('select public.claim_open_job($1, $2)', [orgA, 'job-done'])).rejects.toThrow(/not open/)
})

it('keeps signup and payment one-per-company and allows one alert per claimed job', async () => {
  await db.exec('reset role')
  await db.query(
    `insert into public.owner_alerts (org_id, kind, channel, source_id) values ($1::uuid, 'signup', 'email', $1::text)`,
    [orgA],
  )
  await expect(db.query(
    `insert into public.owner_alerts (org_id, kind, channel, source_id) values ($1::uuid, 'signup', 'email', 'other')`,
    [orgA],
  )).rejects.toThrow(/duplicate|unique/i)
  await db.query(
    `insert into public.owner_alerts (org_id, kind, channel, source_id) values ($1::uuid, 'job_claim', 'email', 'job-1')`,
    [orgA],
  )
  await db.query(
    `insert into public.owner_alerts (org_id, kind, channel, source_id) values ($1::uuid, 'job_claim', 'email', 'job-2')`,
    [orgA],
  )
  await expect(db.query(
    `insert into public.owner_alerts (org_id, kind, channel, source_id) values ($1::uuid, 'job_claim', 'email', 'job-1')`,
    [orgA],
  )).rejects.toThrow(/duplicate|unique/i)
})

it('does not let anon call the claim', async () => {
  await db.exec('set role anon')
  await expect(db.query('select public.claim_open_job($1, $2)', [orgA, 'job-1'])).rejects.toThrow(/permission denied/i)
})
