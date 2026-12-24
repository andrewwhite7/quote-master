import { createError, type H3Event } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const { getUser, from } = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser }, from }),
}))

let role: 'owner' | 'admin' | 'tech'
let memberOrg: string
const tables: string[] = []
const jobOrgs: string[] = []
const warrantyOrgs: string[] = []
const markOrgs: string[] = []
const upserts: Array<Record<string, unknown>> = []

function jobRow(org: string) {
  const other = org === ORG_B
  return {
    id: other ? 'job-b' : 'job-a',
    data: {
      status: 'completed',
      completedAt: '2025-01-01T12:00:00.000Z',
      customerId: other ? 'cust-b' : 'cust-a',
      customer: {
        name: other ? 'Other Co' : 'Own Co',
        phone: '469-555-0100',
        email: other ? 'other@example.com' : 'own@example.com',
        address: other ? '2 Other St' : '1 Own St',
      },
      serviceAddress: other ? '2 Other St' : '1 Own St',
      description: other ? 'Other work' : 'Spring replacement',
      items: [{ name: other ? 'Other work' : 'Spring replacement' }],
    },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  role = 'owner'
  memberOrg = ORG_A
  tables.length = 0
  jobOrgs.length = 0
  warrantyOrgs.length = 0
  markOrgs.length = 0
  upserts.length = 0
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {}
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      order: () => builder,
      limit: () => builder,
      range: async () => {
        tables.push(table)
        if (table === 'jobs') {
          jobOrgs.push(String(filters.org_id ?? ''))
          return { data: [jobRow(String(filters.org_id ?? ''))], error: null }
        }
        if (table === 'warranties') {
          warrantyOrgs.push(String(filters.org_id ?? ''))
          return { data: [], error: null }
        }
        return { data: [], error: null }
      },
      upsert: async (row: Record<string, unknown>) => {
        tables.push(table)
        upserts.push(row)
        markOrgs.push(String(row.org_id ?? ''))
        return { error: null }
      },
      maybeSingle: async () => {
        tables.push(table)
        if (table === 'organizations') return { data: { settings: { businessName: 'Own Co' } }, error: null }
        return { data: null, error: null }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        tables.push(table)
        if (table === 'tune_up_marks') {
          markOrgs.push(String(filters.org_id ?? ''))
          return Promise.resolve({ data: [], error: null }).then(resolve, reject)
        }
        const result = table === 'members'
          ? { data: [{ org_id: memberOrg, role, active: true }], error: memberOrg ? null : { message: 'down' } }
          : { data: [], error: null }
        return Promise.resolve(result).then(resolve, reject)
      },
    }
    return builder
  })
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('setHeader', () => {})
  vi.stubGlobal('getHeader', (_event: unknown, name: string) => name === 'authorization' ? 'Bearer test-token' : undefined)
  vi.stubGlobal('getQuery', (event: { query?: Record<string, unknown> }) => event.query ?? {})
  vi.stubGlobal('readBody', async (event: { body?: unknown }) => event.body ?? {})
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'http://example.test' } }, supabase: { secretKey: 'test-secret' } }))
})

async function listHandler() {
  const mod = await import('../../server/api/tune-up/list.get')
  return mod.default as unknown as (event: H3Event) => Promise<{ rows: Array<{ name: string }> }>
}

async function markHandler() {
  const mod = await import('../../server/api/tune-up/mark.post')
  return mod.default as unknown as (event: H3Event) => Promise<{ ok: boolean }>
}

it('rejects a tech before reading jobs', async () => {
  role = 'tech'
  const run = await listHandler()
  await expect(run({ query: { orgId: ORG_A } } as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can view the tune-up list',
  })
  expect(jobOrgs).toEqual([])
  expect(tables).toEqual(['members'])
})

it('rejects another company id and does not read that company', async () => {
  const run = await listHandler()
  await expect(run({ query: { orgId: ORG_B } } as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
  expect(jobOrgs).toEqual([])
  expect(warrantyOrgs).toEqual([])
})

it('lists only the caller\'s company', async () => {
  const run = await listHandler()
  const result = await run({ query: { orgId: ORG_A } } as H3Event)
  expect(jobOrgs).toEqual([ORG_A])
  expect(warrantyOrgs).toEqual([ORG_A])
  expect(markOrgs).toEqual([ORG_A])
  expect(result.rows.map((row) => row.name)).toEqual(['Own Co'])
})

it('refuses a mark for another company and does not write it', async () => {
  const run = await markHandler()
  await expect(run({
    query: {},
    body: { orgId: ORG_B, rowId: 'c:cust-b', status: 'skip', cycleKey: 'job-b|2025-01-01|' },
  } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
  expect(upserts).toEqual([])
  expect(jobOrgs).toEqual([])
})

it('rejects a tech mark before writing', async () => {
  role = 'tech'
  const run = await markHandler()
  await expect(run({
    query: {},
    body: { rowId: 'c:cust-a', status: 'skip', cycleKey: 'job-a|2025-01-01|' },
  } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can update the tune-up list',
  })
  expect(upserts).toEqual([])
})
