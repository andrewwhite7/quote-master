import { createError, type H3Event } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const TECH = 'tech-user'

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
const invoiceOrgs: string[] = []

const now = new Date()
const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
const at = now.toISOString()

beforeEach(() => {
  vi.resetAllMocks()
  role = 'tech'
  memberOrg = ORG_A
  tables.length = 0
  jobOrgs.length = 0
  invoiceOrgs.length = 0
  getUser.mockResolvedValue({ data: { user: { id: TECH } }, error: null })
  from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {}
    const builder = {
      select: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      order: () => builder,
      range: async () => {
        tables.push(table)
        if (table === 'jobs') {
          jobOrgs.push(String(filters.org_id ?? ''))
          const org = String(filters.org_id ?? '')
          if (org !== ORG_A) {
            return { data: [{ id: 'poison', deleted: false, data: { status: 'completed', assigneeId: TECH, completedAt: at, items: [{ cost: 99 }] } }], error: null }
          }
          return {
            data: [
              { id: 'mine', deleted: false, data: { status: 'completed', assigneeId: TECH, completedAt: at, items: [{ cost: 12, price: 80 }] } },
              { id: 'other', deleted: false, data: { status: 'completed', assigneeId: 'someone-else', completedAt: at } },
            ],
            error: null,
          }
        }
        if (table === 'invoices') {
          invoiceOrgs.push(String(filters.org_id ?? ''))
          return {
            data: [
              { id: 'inv-mine', deleted: false, data: { jobId: 'mine', total: 180, createdAt: at, items: [{ cost: 12 }] } },
              { id: 'inv-other', deleted: false, data: { jobId: 'other', total: 900, createdAt: at } },
            ],
            error: null,
          }
        }
        return { data: [], error: null }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        tables.push(table)
        const result = table === 'members'
          ? { data: [{ org_id: memberOrg, role, active: true }], error: null }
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
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'http://example.test' } }, supabase: { secretKey: 'test-secret' } }))
})

async function handler() {
  const mod = await import('../../server/api/reports/my-month.get')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}

function event(query: Record<string, unknown> = {}) {
  return { query } as H3Event
}

it('returns only this tech’s jobs and invoices, with no cost or profit', async () => {
  const run = await handler()
  const summary = await run(event({ month, tz: 'UTC', orgId: ORG_A }))
  expect(jobOrgs).toEqual([ORG_A])
  expect(invoiceOrgs).toEqual([ORG_A])
  expect(summary).toEqual({ month, timeZone: 'UTC', jobsDone: 1, invoiced: 180 })
  expect(JSON.stringify(summary)).not.toMatch(/cost|grossProfit|unit_cost/i)
})

it('refuses an owner so company totals stay on /reports', async () => {
  role = 'owner'
  const run = await handler()
  await expect(run(event({ month, tz: 'UTC', orgId: ORG_A }))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'My month is for technicians',
  })
  expect(jobOrgs).toEqual([])
})

it('rejects another company id and does not read that company', async () => {
  const run = await handler()
  await expect(run(event({ month, tz: 'UTC', orgId: ORG_B }))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
  expect(jobOrgs).toEqual([])
  expect(invoiceOrgs).toEqual([])
})
