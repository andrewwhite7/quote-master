// Executes tech_upsert_warranty on a scratch Postgres. Unit tests never
// call the function, which is how the ambiguous `id` column shipped.
// Skipped unless WARRANTY_TEST_DATABASE_URL is set (CI provides one).
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from 'pg'
import { describe, expect, it, beforeAll, afterAll, beforeEach } from 'vitest'
import type { CatalogItem, Job, LineItem, Quote, QuoteOption, WarrantyComponent, WarrantyRecord } from '../../app/utils/types'
import { addMonthsDayKey, buildWarrantyRecord } from '../../app/utils/warranty'

const url = process.env.WARRANTY_TEST_DATABASE_URL
const deletedMigrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261212120000_tech_upsert_warranty_refuse_deleted.sql')
const migrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261210120000_warranty_register_fixes.sql')
const bugBashMigrationPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20270101010000_bug_bash_customer_warranty_roles.sql')
const bugBashGuardPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20270101020000_bug_bash_warranty_guard_roles.sql')
const bugBashReviewPath = join(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20270101030000_bug_bash_review_fixes.sql')

const org = '11111111-1111-4111-8111-111111111111'
const tech = '22222222-2222-4222-8222-222222222222'
const owner = '33333333-3333-4333-8333-333333333333'
const other = '44444444-4444-4444-8444-444444444444'

const customer = { name: 'Pat Homeowner', phone: '469-555-0100', email: '', address: '1 Main St' }

function line(id: string, name: string, extra: Partial<LineItem> = {}): LineItem {
  return { id, name, qty: 1, price: 0, ...extra }
}

const items: LineItem[] = [
  line('li-s', 'Standard Springs', { catalogId: 'spr-1' }),
  line('li-r', 'Rollers', { catalogId: 'rollers' }),
  line('li-c', 'Cables & Drums'),
  line('li-st', 'Strut'),
  line('li-o', 'Belt Drive Opener', { catalogId: 'opn-belt' }),
  line('li-lab', 'Service call', { catalogId: 'diag' }),
]

const option: QuoteOption = {
  id: 'opt-1', tier: '', name: 'Standard Spring Pair', features: [], warranty: '',
  items, warrantyTerms: { springs: 24, parts: 60 },
}

const quote: Quote = {
  id: 'q-1', number: 1001, status: 'approved', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
  customer, title: 'Springs', note: '', options: [option], addOns: [], showItems: true,
  approval: { optionId: option.id, addOnIds: [], total: 0, signedName: 'Pat Homeowner', at: '2026-06-01T01:00:00.000Z' },
}

function job(id: string, extra: Partial<Job> = {}): Job {
  return {
    id, createdAt: '2026-06-15T15:00:00.000Z', updatedAt: '2026-06-15T16:00:00.000Z',
    status: 'completed', customer, customerId: 'cust-1', serviceAddress: '1 Main St',
    description: '', items, scheduledDate: '', arrivalWindow: '',
    assigneeId: tech, assigneeName: 'Tech', quoteId: 'q-1', equipmentId: 'eq-1',
    completedAt: '2026-06-15T17:00:00.000Z', ...extra,
  }
}

const harness = `
drop schema if exists public cascade;
drop schema if exists auth cascade;
create schema auth;
create schema public;
grant usage on schema public, auth to public;

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to public;

do $$ begin
  create role anon nologin;
exception when duplicate_object then null;
end $$;
do $$ begin
  create role authenticated nologin;
exception when duplicate_object then null;
end $$;
grant authenticated to current_user;
grant anon to current_user;

create type public.member_role as enum ('owner', 'admin', 'tech');
create table public.members (
  org_id uuid not null,
  user_id uuid not null,
  role public.member_role not null,
  active boolean not null default true,
  primary key (org_id, user_id)
);
create function public.my_role(org uuid)
returns public.member_role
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
  primary key (org_id, id)
);
create table public.quotes (
  org_id uuid not null,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  primary key (org_id, id)
);
create table public.catalog_items (
  org_id uuid not null,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  primary key (org_id, id)
);
create table public.customers (
  org_id uuid not null,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  primary key (org_id, id)
);
create table public.warranties (
  org_id uuid not null,
  id text not null,
  data jsonb not null,
  rev bigint not null default 0,
  deleted boolean not null default false,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, id)
);

create function public.check_rev()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.rev is distinct from old.rev then
    return null;
  end if;
  new.rev := old.rev + 1;
  return new;
end
$$;
create trigger a0_check_rev before update on public.warranties
  for each row execute function public.check_rev();

alter table public.warranties enable row level security;
grant usage on schema public to authenticated, anon;
grant select, insert, update on public.warranties to authenticated;

create policy "members read warranties" on public.warranties
  for select to authenticated using (public.my_role(org_id) is not null);
create policy "owners admins add warranties" on public.warranties
  for insert to authenticated with check (public.my_role(org_id) in ('owner', 'admin'));
create policy "owners admins edit warranties" on public.warranties
  for update to authenticated
  using (public.my_role(org_id) in ('owner', 'admin'))
  with check (public.my_role(org_id) in ('owner', 'admin'));
`

describe.skipIf(!url)('tech_upsert_warranty on postgres', () => {
  const client = new Client({ connectionString: url })

  beforeAll(async () => {
    await client.connect()
    await client.query(harness)
    await client.query(readFileSync(migrationPath, 'utf8'))
    await client.query(readFileSync(deletedMigrationPath, 'utf8'))
    await client.query(readFileSync(bugBashMigrationPath, 'utf8'))
    await client.query(readFileSync(bugBashGuardPath, 'utf8'))
    await client.query(readFileSync(bugBashReviewPath, 'utf8'))
    await client.query(
      `insert into public.members (org_id, user_id, role, active) values
        ($1, $2, 'tech', true), ($1, $3, 'owner', true)`,
      [org, tech, owner],
    )
    await client.query(
      `insert into public.quotes (org_id, id, data) values ($1, $2, $3::jsonb)`,
      [org, quote.id, JSON.stringify(quote)],
    )
    for (const row of [job('job-1'), job('job-open', { status: 'scheduled', completedAt: undefined }), job('job-other', { assigneeId: other })]) {
      await client.query(
        `insert into public.jobs (org_id, id, data) values ($1, $2, $3::jsonb)`,
        [org, row.id, JSON.stringify(row)],
      )
    }
  }, 30_000)

  afterAll(async () => {
    await client.end()
  })

  beforeEach(async () => {
    await client.query('reset role')
    await client.query(`select set_config('request.jwt.claim.sub', '', false)`)
  })

  async function asRole(userId: string, fn: () => Promise<void>) {
    await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])
    await client.query('set role authenticated')
    try {
      await fn()
    } finally {
      await client.query('reset role')
    }
  }

  async function warranty(id: string): Promise<{ data: WarrantyRecord, rev: string }> {
    const { rows } = await client.query(`select data, rev::text from public.warranties where org_id = $1 and id = $2`, [org, id])
    return rows[0]
  }

  function shape(c: WarrantyComponent | Record<string, unknown>) {
    const row = c as WarrantyComponent
    return {
      key: row.key,
      category: row.category,
      label: row.label,
      catalogId: row.catalogId ?? null,
      equipmentId: row.equipmentId ?? null,
      termMonths: row.termMonths ?? null,
      lifetime: row.lifetime,
      expiresAt: row.expiresAt ?? null,
      coverage: row.coverage,
      notes: row.notes ?? null,
    }
  }

  it('stores a new tech record from the job, not the payload, and supersedes only that equipment', async () => {
    const built = buildWarrantyRecord(job('job-1'), quote, [] as CatalogItem[], '2026-06-15T18:00:00.000Z')
    expect(built?.startDate).toBe('2026-06-15')

    const older = (id: string, equipmentId: string, extra: Partial<WarrantyRecord> = {}): WarrantyRecord => ({
      id, source: 'job', jobId: id.slice(2), customer, serviceAddress: '1 Main St', equipmentId,
      startDate: '2024-01-01',
      components: [
        { key: 'springs', category: 'springs', label: 'Old springs', termMonths: 24, lifetime: false, expiresAt: '2026-01-01', coverage: 'covered', equipmentId },
        { key: 'cables', category: 'cables', label: 'Old cables', termMonths: 24, lifetime: false, expiresAt: '2026-01-01', coverage: 'covered', equipmentId },
      ],
      claims: [], createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z', ...extra,
    })
    for (const row of [older('w_old', 'eq-1'), older('w_other', 'eq-2'), older('w_void', 'eq-1', { voidedAt: '2025-01-01T00:00:00.000Z', voidReason: 'Sale unwound' })]) {
      await client.query(`insert into public.warranties (org_id, id, data) values ($1, $2, $3::jsonb)`, [org, row.id, JSON.stringify(row)])
    }

    const forged = {
      id: 'w_job-1', source: 'manual', jobId: 'job-1',
      customer: { ...customer, name: 'Someone Else' },
      serviceAddress: '99 Other St', equipmentId: 'eq-2',
      startDate: '2030-01-01', optionName: 'Lifetime Everything',
      voidedAt: '2030-01-02T00:00:00.000Z', voidReason: 'tech void', edited: true,
      components: [{
        key: 'springs', category: 'springs', label: 'Lifetime everything',
        termMonths: null, lifetime: true, expiresAt: null, coverage: 'covered', equipmentId: 'eq-2',
      }],
      claims: [
        { id: 'c1', at: '2026-06-15T18:00:00.000Z', byUserId: tech, byName: 'Tech', note: 'Spring snapped', componentKeys: ['springs'], resolution: 'Covered', resolvedAt: '2026-06-15T19:00:00.000Z' },
        { note: 'noid' },
      ],
      createdAt: '2026-06-15T18:00:00.000Z', updatedAt: '2026-06-15T18:00:00.000Z',
    }

    await asRole(tech, async () => {
      const { rows } = await client.query(
        `select id, rev::text from public.tech_upsert_warranty($1, $2, $3::jsonb, null)`,
        [org, 'w_job-1', JSON.stringify(forged)],
      )
      // The old function raised "column reference id is ambiguous" here.
      expect(rows).toEqual([{ id: 'w_job-1', rev: '0' }])
    })

    const stored = await warranty('w_job-1')
    expect(stored.data.source).toBe('job')
    expect(stored.data.customer.name).toBe('Pat Homeowner')
    expect(stored.data.serviceAddress).toBe('1 Main St')
    expect(stored.data.equipmentId).toBe('eq-1')
    expect(stored.data.optionName).toBe('Standard Spring Pair')
    expect(stored.data.startDate).toBe(built!.startDate)
    expect(stored.data.voidedAt).toBeUndefined()
    expect(stored.data.edited).toBeUndefined()
    expect(stored.data.components.map(shape)).toEqual(built!.components.map(shape))
    expect(stored.data.claims).toEqual([{
      id: 'c1', at: '2026-06-15T18:00:00.000Z', byUserId: tech, byName: 'Tech', note: 'Spring snapped', componentKeys: ['springs'],
    }])
    expect(stored.data.components.find((c) => c.category === 'springs')).toMatchObject({ termMonths: 24, lifetime: false, coverage: 'covered' })

    const sameDoor = await warranty('w_old')
    expect(sameDoor.data.components.find((c) => c.category === 'springs')).toMatchObject({ supersededAt: stored.data.startDate, supersededByJobId: 'job-1' })
    expect(sameDoor.data.components.find((c) => c.category === 'cables')).toMatchObject({ supersededAt: stored.data.startDate, supersededByJobId: 'job-1' })
    expect(sameDoor.rev).toBe('1')
    const otherDoor = await warranty('w_other')
    expect(otherDoor.data.components.every((c) => !c.supersededAt)).toBe(true)
    const voided = await warranty('w_void')
    expect(voided.data.components.every((c) => !c.supersededAt)).toBe(true)
    expect(voided.data.voidedAt).toBe('2025-01-01T00:00:00.000Z')
  })

  it('keeps a visit link and refuses an outcome', async () => {
    const withVisit = {
      id: 'w_job-1', source: 'job', jobId: 'job-1',
      claims: [{ id: 'c1', at: '2026-06-15T18:00:00.000Z', byUserId: tech, byName: 'Tech', note: 'Spring snapped', componentKeys: ['springs'], visitJobId: 'job-visit' }],
    }
    await asRole(tech, async () => {
      const { rows } = await client.query(
        `select id, rev::text from public.tech_upsert_warranty($1, $2, $3::jsonb, 0)`,
        [org, 'w_job-1', JSON.stringify(withVisit)],
      )
      expect(rows).toEqual([{ id: 'w_job-1', rev: '1' }])
    })
    expect((await warranty('w_job-1')).data.claims[0]).toMatchObject({ id: 'c1', visitJobId: 'job-visit' })
    expect((await warranty('w_job-1')).data.components.find((c) => c.category === 'springs')!.termMonths).toBe(24)

    await asRole(tech, async () => {
      const stale = await client.query(
        `select id from public.tech_upsert_warranty($1, $2, $3::jsonb, 0)`,
        [org, 'w_job-1', JSON.stringify(withVisit)],
      )
      expect(stale.rows).toEqual([])
    })
    expect((await warranty('w_job-1')).rev).toBe('1')

    const withOutcome = {
      ...withVisit,
      claims: [{ ...withVisit.claims[0], resolution: 'Covered — repaired at no charge', resolvedAt: '2026-06-16T12:00:00.000Z' }],
    }
    await asRole(tech, async () => {
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, $2, $3::jsonb, 1)`,
        [org, 'w_job-1', JSON.stringify(withOutcome)],
      )).rejects.toThrow(/tech cannot set a claim outcome/)
    })
    const after = await warranty('w_job-1')
    expect(after.data.claims[0]!.resolution).toBeUndefined()
    expect(after.data.claims[0]!.visitJobId).toBe('job-visit')
    expect(after.rev).toBe('1')

    await asRole(tech, async () => {
      await client.query(
        `select id from public.tech_upsert_warranty($1, $2, $3::jsonb, 1)`,
        [org, 'w_job-1', JSON.stringify({
          ...withVisit,
          claims: [...withVisit.claims, { note: 'noid' }, { note: 'noid-again' }],
        })],
      )
    })
    expect((await warranty('w_job-1')).data.claims.map((c) => c.id)).toEqual(['c1'])
  })

  it('refuses a write to a soft-deleted warranty with WD410 and leaves the row alone (#197)', async () => {
    const row = { id: 'w_deleted', source: 'job', jobId: 'job-1', claims: [], components: [] }
    await client.query(`insert into public.warranties (org_id, id, data, deleted) values ($1, 'w_deleted', $2::jsonb, true)`, [org, JSON.stringify(row)])
    const before = await warranty('w_deleted')
    const claim = { ...row, claims: [{ id: 'c9', at: '2026-06-15T18:00:00.000Z', byUserId: tech, byName: 'Tech', note: 'late edit' }] }
    await asRole(tech, async () => {
      for (const rev of [null, 0, 99]) {
        await expect(client.query(
          `select id from public.tech_upsert_warranty($1, 'w_deleted', $2::jsonb, $3)`,
          [org, JSON.stringify(claim), rev],
        )).rejects.toMatchObject({ code: 'WD410' })
      }
    })
    const after = await warranty('w_deleted')
    expect(after.data).toEqual(before.data)
    expect(after.rev).toBe(before.rev)
  })

  it('rejects a record that is not the caller\'s completed job', async () => {
    await asRole(tech, async () => {
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, 'manual-1', $2::jsonb, null)`,
        [org, JSON.stringify({ jobId: 'job-1', source: 'housecall', components: [] })],
      )).rejects.toThrow(/warranty record must match its job/)
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, 'w_job-other', $2::jsonb, null)`,
        [org, JSON.stringify({ jobId: 'job-other' })],
      )).rejects.toThrow(/not assigned to this job/)
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, 'w_job-open', $2::jsonb, null)`,
        [org, JSON.stringify({ jobId: 'job-open' })],
      )).rejects.toThrow(/job is not complete/)
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, 'w_missing', $2::jsonb, null)`,
        [org, JSON.stringify({ jobId: 'missing' })],
      )).rejects.toThrow(/not assigned to this job/)
    })
    await asRole('55555555-5555-4555-8555-555555555555', async () => {
      await expect(client.query(
        `select id from public.tech_upsert_warranty($1, 'w_job-1', $2::jsonb, null)`,
        [org, JSON.stringify({ jobId: 'job-1' })],
      )).rejects.toThrow(/not authorized/)
    })
    const { rows } = await client.query(`select id from public.warranties where org_id = $1 and id = any($2)`, [org, ['manual-1', 'w_job-other', 'w_job-open', 'w_missing']])
    expect(rows).toEqual([])
  })

  it('blocks a tech direct write and lets an owner keep custom terms', async () => {
    await asRole(tech, async () => {
      await expect(client.query(
        `insert into public.warranties (org_id, id, data) values ($1, 'w_job-1', $2::jsonb)`,
        [org, JSON.stringify({ jobId: 'job-1', source: 'job' })],
      )).rejects.toThrow(/row-level security/)
      // No permissive update policy matches a tech, so the row is not
      // visible to UPDATE and nothing changes.
      const updated = await client.query(
        `update public.warranties set data = data || '{"edited":true}'::jsonb where org_id = $1 and id = 'w_job-1' returning id`,
        [org],
      )
      expect(updated.rows).toEqual([])
    })
    expect((await warranty('w_job-1')).data.edited).toBeUndefined()

    await asRole(owner, async () => {
      await client.query(
        `insert into public.warranties (org_id, id, data) values ($1, 'w_manual', $2::jsonb)`,
        [org, JSON.stringify({
          id: 'w_manual', source: 'housecall', customer, serviceAddress: '1 Main St', startDate: '2020-01-01',
          components: [{ key: 'springs', category: 'springs', label: 'Old springs', termMonths: 36, lifetime: false, expiresAt: '2023-01-01', coverage: 'covered' }],
          claims: [], createdAt: '2020-01-01T00:00:00.000Z', updatedAt: '2020-01-01T00:00:00.000Z',
        })],
      )
    })
    const manual = await warranty('w_manual')
    expect(manual.data.source).toBe('housecall')
    expect(manual.data.components[0]).toMatchObject({ termMonths: 36, coverage: 'covered' })
  })

  it('updates an existing record in place: outcome, edited terms, housecall, and another tech\'s job', async () => {
    const claim = (extra: Record<string, string> = {}) => ({
      id: 'c1', at: '2026-01-01T00:00:00.000Z', byUserId: owner, byName: 'Office', note: 'Broke', componentKeys: ['springs'], ...extra,
    })
    const springs = (months: number) => ({
      key: 'springs', category: 'springs', label: 'Springs', termMonths: months, lifetime: false, expiresAt: '2026-01-01', coverage: 'covered', equipmentId: 'eq-1',
    })
    const row = (id: string, extra: Record<string, unknown>) => ({
      id, source: 'job', customer, serviceAddress: '1 Main St', startDate: '2024-01-01',
      components: [springs(24)], claims: [claim()],
      createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z', ...extra,
    })
    const records = [
      row('w_job-a', { jobId: 'job-1', claims: [claim({ resolution: 'Covered', resolvedAt: '2026-02-01T00:00:00.000Z' })] }),
      row('w_job-b', { jobId: 'job-1', edited: true, components: [springs(36)] }),
      row('manual-hc', { source: 'housecall', jobId: undefined }),
      row('w_job-other', { jobId: 'job-other' }),
    ]
    for (const rec of records) {
      await client.query(`insert into public.warranties (org_id, id, data) values ($1, $2, $3::jsonb)`, [org, rec.id, JSON.stringify(rec)])
    }
    const upload = (rec: (typeof records)[number]) => JSON.stringify({
      ...rec,
      components: [springs(999)],
      claims: [...(rec.claims as object[]), { id: 'c-new', at: '2026-06-20T00:00:00.000Z', byUserId: tech, byName: 'Tech', note: 'New claim', componentKeys: ['springs'] }],
    })
    await asRole(tech, async () => {
      for (const rec of records) {
        const { rows } = await client.query(
          `select id, rev::text from public.tech_upsert_warranty($1, $2, $3::jsonb, 0)`,
          [org, rec.id, upload(rec)],
        )
        expect(rows[0].id).toBe(rec.id)
      }
    })
    const savedA = await warranty('w_job-a')
    expect(savedA.data.claims.map((c) => c.id)).toEqual(['c1', 'c-new'])
    expect(savedA.data.claims[0]).toMatchObject({ resolution: 'Covered' })
    expect(savedA.data.components[0]).toMatchObject({ termMonths: 24 })
    const savedB = await warranty('w_job-b')
    expect(savedB.data.components[0]).toMatchObject({ termMonths: 36 })
    expect(savedB.data.edited).toBe(true)
    expect(savedB.data.claims.map((c) => c.id)).toEqual(['c1', 'c-new'])
    const savedC = await warranty('manual-hc')
    expect(savedC.data.source).toBe('housecall')
    expect(savedC.data.claims.map((c) => c.id)).toEqual(['c1', 'c-new'])
    const savedD = await warranty('w_job-other')
    expect(savedD.data.claims.map((c) => c.id)).toEqual(['c1', 'c-new'])
    expect(savedD.data.components[0]).toMatchObject({ termMonths: 24 })

    const rev = savedA.rev
    await asRole(tech, async () => {
      const { rows } = await client.query(
        `select rev::text from public.tech_upsert_warranty($1, 'w_job-a', $2::jsonb, $3)`,
        [org, JSON.stringify(savedA.data), rev],
      )
      expect(rows[0].rev).toBe(rev)
    })
    expect((await warranty('w_job-a')).rev).toBe(rev)
  })

  it('matches the app month and category rules', async () => {
    const months = await client.query(`select public.warranty_add_months('2026-01-31', 1)::text as d`)
    expect(months.rows[0].d).toBe(addMonthsDayKey('2026-01-31', 1))
    const text = await client.query(`select public.warranty_months_from_text('5-year spring warranty') as t`)
    expect(text.rows[0].t).toEqual({ months: 60 })
    const cats = await client.query(
      `select public.warranty_line_categories($1::jsonb) as c`,
      [JSON.stringify({ name: 'Cables & Drums' })],
    )
    expect(cats.rows[0].c).toEqual(['cables', 'drums'])
    const labor = await client.query(
      `select public.warranty_line_categories($1::jsonb) as c`,
      [JSON.stringify({ name: 'Spring repair', catalogId: 'diag' })],
    )
    expect(labor.rows[0].c).toEqual([])
  })
})
