// QA fixes: tech invoice access, company-zone warranty days, idempotent job create.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import type { Job } from '../../app/utils/types'

vi.mock('../../app/utils/tabLock', async () => {
  const { ref } = await import('vue')
  return {
    otherTab: ref(false),
    claimTab: async (_org: string, hooks: { onGranted: () => void }) => { hooks.onGranted(); return true },
    releaseTabLock: () => {},
    handoffTab: async () => {},
    confirmStillHolder: async () => true,
    tabClaimPending: () => false,
  }
})
vi.mock('../../app/composables/usePhotos', () => ({
  startPhotoSync: async () => {},
  stopPhotoSync: () => {},
  photoPumpSettled: async () => {},
  retryFailedPhotos: async () => {},
}))

const org = '11111111-1111-4111-8111-111111111111'
const tech = '22222222-2222-4222-8222-222222222222'
const other = '44444444-4444-4444-8444-444444444444'
const migration = readFileSync('supabase/migrations/20270101040000_bug_bash_qa_fixes.sql', 'utf8')
const lookup = readFileSync('supabase/migrations/20270101060000_tech_invoice_job_lookup.sql', 'utf8')

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    grant authenticated to current_user;
    create schema auth;
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create table public.members (org_id uuid, user_id uuid, role text, active boolean default true, primary key (org_id, user_id));
    insert into public.members values ('${org}', '${tech}', 'tech', true), ('${org}', '${other}', 'tech', true);
    create or replace function public.my_role(org uuid) returns text language sql stable as $$
      select role from public.members where org_id = $1 and user_id = auth.uid() and active
    $$;
    create table public.organizations (id uuid primary key, settings jsonb not null default '{}'::jsonb);
    insert into public.organizations values ('${org}', '{"timeZone":"America/Chicago"}'::jsonb);
    create table public.jobs (org_id uuid, id text, data jsonb, deleted boolean default false, primary key (org_id, id));
    create table public.invoices (org_id uuid, id text, data jsonb, deleted boolean default false, primary key (org_id, id));
    create or replace function public.without_costs(value jsonb) returns jsonb language sql immutable as $$ select value $$;
    create or replace function public.job_assignee_ids(data jsonb) returns text[] language sql immutable as $$
      select case
        when jsonb_typeof(data -> 'assigneeIds') = 'array' then array(select jsonb_array_elements_text(data -> 'assigneeIds'))
        when coalesce(data ->> 'assigneeId', '') <> '' then array[data ->> 'assigneeId']
        else array[]::text[]
      end
    $$;
    create or replace function public.job_is_unassigned(data jsonb) returns boolean language sql immutable as $$
      select cardinality(public.job_assignee_ids(data)) = 0
    $$;
    create or replace function public.tech_may_access_job(data jsonb) returns boolean language sql stable as $$
      select public.job_is_unassigned(data) or (auth.uid() is not null and auth.uid()::text = any(public.job_assignee_ids(data)))
    $$;
    create or replace function public.warranty_claims_for_tech_insert(value jsonb) returns jsonb language sql immutable as $$ select coalesce(value, '[]'::jsonb) $$;
    create or replace function public.warranty_components_for_job(p_org_id uuid, p_job jsonb, p_start date) returns jsonb language sql stable as $$
      select '{"components":[{"label":"Springs"}]}'::jsonb
    $$;
    grant usage on schema public, auth to authenticated;
    grant select on public.members, public.organizations, public.jobs to authenticated;
    grant select, update on public.invoices to authenticated;
    grant execute on function public.my_role(uuid), public.tech_may_access_job(jsonb), auth.uid() to authenticated;
    insert into public.jobs values
      ('${org}', 'job-mine', '{"status":"invoiced","assigneeId":"${tech}","invoiceId":"inv-mine","completedAt":"2027-01-01T01:30:00.000Z"}'::jsonb, false),
      ('${org}', 'job-other', '{"status":"invoiced","assigneeId":"${other}","invoiceId":"inv-other"}'::jsonb, false);
    insert into public.invoices values
      ('${org}', 'inv-mine', '{"jobId":"job-mine","total":180,"status":"unpaid"}'::jsonb, false),
      ('${org}', 'inv-other', '{"jobId":"job-other","total":90,"status":"unpaid"}'::jsonb, false);
  `)
  // The migration recreates warranty_record_for_tech_insert, which needs the stubs above.
  await db.exec(migration)
  await db.exec(`
    alter table public.invoices enable row level security;
    create policy "owners admins read invoices" on public.invoices for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
  `)
  // Policies from the migration were created before RLS was enabled; recreate them now.
  await db.exec(`
    drop policy if exists "techs read job invoices" on public.invoices;
    drop policy if exists "techs edit job invoices" on public.invoices;
  `)
  await db.exec(migration)
  // Techs cannot select jobs. The invoice policy must still see the assigned job.
  await db.exec(`
    alter table public.jobs enable row level security;
    create policy "owners admins read jobs" on public.jobs for select to authenticated using (public.my_role(org_id) in ('owner', 'admin'));
  `)
  await db.exec(lookup)
  await db.exec(`grant execute on function public.tech_may_read_job_invoice(uuid, text) to authenticated`)
})

afterAll(async () => { await db.close() })

it('lets an assigned tech read that job invoice and its balance, and hides another tech’s invoice', async () => {
  await db.exec(`select set_config('request.jwt.claim.sub', '${tech}', false)`)
  await db.exec(`set role authenticated`)
  const mine = await db.query<{ id: string, data: { total: number } }>(`select id, data from public.invoices where id = 'inv-mine'`)
  const hidden = await db.query(`select id from public.invoices where id = 'inv-other'`)
  await db.exec(`reset role`)
  expect(mine.rows).toHaveLength(1)
  expect(mine.rows[0]!.data.total).toBe(180)
  expect(hidden.rows).toHaveLength(0)
})

it('keeps job prices on the tech job payload and strips cost', async () => {
  const result = await db.query<{ clean: { invoiceId?: string, items: Array<{ price: number, cost?: number }> } }>(`
    select public.job_without_money('{"invoiceId":"inv-mine","partsCost":18,"items":[{"name":"Spring","price":180,"cost":40}]}'::jsonb) as clean
  `)
  const clean = result.rows[0]!.clean
  expect(clean.invoiceId).toBe('inv-mine')
  expect(clean.items[0]!.price).toBe(180)
  expect(clean.items[0]!.cost).toBeUndefined()
})

it('starts a warranty on the Chicago day when completion is after UTC midnight', async () => {
  const day = await db.query<{ warranty_start_day: string }>(`
    select public.warranty_start_day('${org}'::uuid, '2027-01-01T01:30:00.000Z')::text as warranty_start_day
  `)
  expect(day.rows[0]!.warranty_start_day).toBe('2026-12-31')
})

function fakeDb() {
  const builder = () => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal', 'delete', 'update', 'upsert']) b[m] = () => b
    b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1001, next_invoice_number: 1001 }, error: null })
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
    return b
  }
  const auth = { getSession: async () => ({ data: { session: { user: { id: 'owner-1' } } } }) }
  return { auth, from: builder, rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) } }
}

const mem = new Map<string, string>()
afterEach(() => { closeStore(); mem.clear(); vi.unstubAllGlobals() })

it('creates one job when Create job is saved twice with the same id, and delete removes every copy', async () => {
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('sessionStorage', storage)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('useSupabaseClient', () => fakeDb())
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
  const member: Membership = { userId: 'owner-1', email: 'owner@example.com', orgId: 'org-qa', orgName: 'Example Co', role: 'owner', displayName: 'Owner', onboarded: true }
  await initStore(member)
  currentSync()?.stop()
  const { addJob, deleteJob, state } = useStore()
  const job = {
    id: 'job-dup', createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T15:00:00.000Z',
    status: 'scheduled', customer: { name: 'Pat', phone: '469-555-0100', email: '', address: '' },
    serviceAddress: '', description: 'Spring', items: [], scheduledDate: '', arrivalWindow: '',
    assigneeId: '', assigneeName: '',
  } as Job
  addJob(job)
  addJob({ ...job })
  expect(state.jobs.filter((j) => j.id === 'job-dup')).toHaveLength(1)
  state.jobs.unshift({ ...job })
  deleteJob('job-dup')
  expect(state.jobs.some((j) => j.id === 'job-dup')).toBe(false)
})
