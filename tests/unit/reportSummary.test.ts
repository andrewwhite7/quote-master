import { createError, type H3Event } from 'h3'
import { beforeEach, expect, it, vi } from 'vitest'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const { getUser, from, rpc } = vi.hoisted(() => ({
  getUser: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser }, from, rpc }),
}))

let role: 'owner' | 'admin' | 'tech'
let memberOrg: string
let functionMissing: boolean
let sandbox: boolean
const tables: string[] = []
const rpcOrgs: string[] = []
const quoteOrgs: string[] = []
const jobOrgs: string[] = []
const orgReads: unknown[] = []

const now = new Date()
const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
const at = now.toISOString()

function ownRow() {
  return {
    id: 'q-own',
    status: 'approved',
    created_at: at,
    last_sent_at: at,
    declined_at: null,
    approved_at: at,
    option_id: 'b',
    approval_total: 100,
    options: [{ id: 'b', tier: 'Better' }],
    first_sent_at: at,
    link_expires_at: null,
  }
}

function poisonRow() {
  return { ...ownRow(), id: 'q-other', approval_total: 99999, option_id: 't', options: [{ id: 't', tier: 'Best' }] }
}

function storedQuote(org: string) {
  const poison = org === ORG_B
  return {
    id: poison ? 'q-other' : 'q-own',
    status: 'approved',
    deleted: false,
    data: {
      createdAt: at,
      lastSentAt: at,
      approval: { at, optionId: poison ? 't' : 'b', total: poison ? 99999 : 100 },
      options: [{ id: poison ? 't' : 'b', tier: poison ? 'Best' : 'Better' }],
    },
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  role = 'owner'
  memberOrg = ORG_A
  functionMissing = false
  sandbox = false
  tables.length = 0
  rpcOrgs.length = 0
  quoteOrgs.length = 0
  jobOrgs.length = 0
  orgReads.length = 0
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {}
    const builder = {
      select: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      in: () => builder,
      order: () => builder,
      limit: () => builder,
      range: async () => {
        tables.push(table)
        if (table === 'quotes') {
          quoteOrgs.push(filters.org_id)
          const org = String(filters.org_id ?? '')
          return { data: filters.deleted === false ? [storedQuote(org)] : [], error: null }
        }
        if (table === 'jobs') {
          jobOrgs.push(filters.org_id)
          return { data: [], error: null }
        }
        return { data: [], error: null }
      },
      maybeSingle: async () => {
        tables.push(table)
        if (table === 'organizations') {
          orgReads.push(filters.id)
          return { data: { qa_sandbox: sandbox, settings: { validDays: 30, summitHistory: [poisonRow()] } }, error: null }
        }
        return { data: null, error: null }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        tables.push(table)
        const result = table === 'members'
          ? { data: [{ org_id: memberOrg, role, active: true }], error: memberOrg ? null : { message: 'down' } }
          : { data: [], error: null }
        return Promise.resolve(result).then(resolve, reject)
      },
    }
    return builder
  })
  rpc.mockImplementation((_name: string, args: { p_org: string }) => ({
    range: async (from: number) => {
      rpcOrgs.push(args.p_org)
      if (functionMissing) {
        return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.report_quote_facts in the schema cache' } }
      }
      if (from > 0) return { data: [], error: null }
      return { data: [args.p_org === ORG_B ? poisonRow() : ownRow()], error: null }
    },
  }))
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('setHeader', () => {})
  vi.stubGlobal('getHeader', (_event: unknown, name: string) => name === 'authorization' ? 'Bearer test-token' : undefined)
  vi.stubGlobal('getQuery', (event: { query?: Record<string, unknown> }) => event.query ?? {})
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'http://example.test' } }, supabase: { secretKey: 'test-secret' } }))
})

async function handler() {
  const mod = await import('../../server/api/reports/summary.get')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}

function event(query: Record<string, unknown> = {}) {
  return { query } as H3Event
}

it('rejects a tech before reading quotes', async () => {
  role = 'tech'
  const run = await handler()
  await expect(run(event({ month, tz: 'UTC', orgId: ORG_A }))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can view reports',
  })
  expect(rpcOrgs).toEqual([])
  expect(tables).toEqual(['members'])
})

it('rejects another company id and does not read that company', async () => {
  const run = await handler()
  await expect(run(event({ month, tz: 'UTC', orgId: ORG_B }))).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
  expect(rpcOrgs).toEqual([])
  expect(quoteOrgs).toEqual([])
  expect(tables).toEqual(['members'])
})

it('summarizes only the caller’s company', async () => {
  const run = await handler()
  const summary = await run(event({ month, tz: 'UTC', orgId: ORG_A }))
  expect(rpcOrgs).toEqual([ORG_A])
  expect(orgReads).toEqual([ORG_A])
  expect(summary.totalSold).toBe(100)
  expect(summary.averageTicket).toBe(100)
  expect(summary.closeRate).toBe(1)
  expect(summary.sent).toBe(1)
  expect(summary.approved).toBe(1)
  expect(jobOrgs).toEqual([ORG_A])
  expect(Array.isArray(summary.techs)).toBe(true)
  expect(summary.jobsDone).toBe(0)
  expect(summary.paidRevenue).toBe(0)
  expect(summary.grossProfit).toBeNull()
  expect(tables).toContain('invoices')
})

it('still excludes the other company when the report function is not installed yet', async () => {
  functionMissing = true
  const run = await handler()
  const summary = await run(event({ month, tz: 'UTC' }))
  expect(rpcOrgs).toEqual([ORG_A])
  expect(quoteOrgs.every((org) => org === ORG_A)).toBe(true)
  expect(quoteOrgs).not.toContain(ORG_B)
  expect(jobOrgs).toEqual([ORG_A])
  expect(summary.totalSold).toBe(100)
  expect(summary.optionMix).toMatchObject({ better: { count: 1 } })
})

it('lets an admin through and refuses a month outside the last 12', async () => {
  role = 'admin'
  const run = await handler()
  await expect(run(event({ month: '2001-01', tz: 'UTC' }))).rejects.toMatchObject({ statusCode: 400 })
  expect(rpcOrgs).toEqual([])
})

it('includes sample history only for the dedicated Summit QA sandbox', async () => {
  const run = await handler()
  const totals = () => run(event({ month, tz: 'UTC', orgId: memberOrg }))
  sandbox = true
  expect(await totals()).toMatchObject({ totalSold: 100 })
  memberOrg = '42300000-8c63-430c-94a2-77ae2c9a4a32'
  sandbox = false
  expect(await totals()).toMatchObject({ totalSold: 100 })
  sandbox = true
  expect(await totals()).toMatchObject({ totalSold: 100099 })
})
