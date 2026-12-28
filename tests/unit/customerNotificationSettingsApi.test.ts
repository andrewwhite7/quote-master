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
let storedSettings: Record<string, unknown>
const updates: Array<Record<string, unknown>> = []
const tables: string[] = []
let pendingUpdate: Record<string, unknown> | null = null

beforeEach(() => {
  vi.resetAllMocks()
  vi.resetModules()
  role = 'owner'
  memberOrg = ORG_A
  storedSettings = { businessName: 'Own Co' }
  updates.length = 0
  tables.length = 0
  pendingUpdate = null
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {}
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      order: () => builder,
      limit: () => builder,
      update: (value: { settings?: Record<string, unknown> }) => {
        pendingUpdate = value.settings ?? null
        return builder
      },
      maybeSingle: async () => {
        tables.push(table)
        if (table === 'members') return { data: memberOrg ? { org_id: memberOrg, role, active: true } : null, error: null }
        return { data: null, error: null }
      },
      single: async () => {
        tables.push(table)
        if (table === 'organizations') {
          return { data: { name: 'Own Co', settings: storedSettings, qa_sandbox: true }, error: null }
        }
        return { data: null, error: null }
      },
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => {
        tables.push(table)
        if (pendingUpdate) {
          updates.push({ org_id: filters.id ?? filters.org_id, settings: pendingUpdate })
          storedSettings = pendingUpdate
          pendingUpdate = null
        }
        const result = table === 'members'
          ? { data: [{ org_id: memberOrg, role, active: true }], error: null }
          : { data: null, error: null }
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
  vi.stubGlobal('adminClient', () => ({ auth: { getUser }, from }))
  vi.stubGlobal('getOrg', async () => ({ name: 'Own Co', settings: storedSettings, business: 'Own Co', qaSandbox: true }))
})

async function getHandler() {
  const mod = await import('../../server/api/notifications/settings.get')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}

async function patchHandler() {
  const mod = await import('../../server/api/notifications/settings.patch')
  return mod.default as unknown as (event: H3Event) => Promise<Record<string, unknown>>
}

it('lets an owner read defaults when settings are missing', async () => {
  const run = await getHandler()
  const result = await run({ query: {} } as H3Event)
  expect(result).toMatchObject({
    notifyJobBooked: false,
    notifyDayBefore: false,
    notifyJobFinished: false,
    notifyTechJobReminders: true,
    quietHoursStart: '21:00',
    quietHoursEnd: '08:00',
    timeZone: 'America/Chicago',
    reviewUrl: '',
  })
})

it('lets an admin save notification settings', async () => {
  role = 'admin'
  const run = await patchHandler()
  const result = await run({
    query: {},
    body: { notifyDayBefore: true, reviewUrl: 'https://example.com/review', timeZone: 'America/Denver' },
  } as unknown as H3Event)
  expect(result).toMatchObject({
    notifyDayBefore: true,
    reviewUrl: 'https://example.com/review',
    timeZone: 'America/Denver',
  })
  expect(updates).toHaveLength(1)
  expect(updates[0]?.settings).toMatchObject({
    businessName: 'Own Co',
    notifyDayBefore: true,
    reviewUrl: 'https://example.com/review',
  })
})

it('rejects a tech before reading or writing notification settings', async () => {
  role = 'tech'
  const get = await getHandler()
  await expect(get({ query: {} } as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can view customer email settings',
  })
  const patch = await patchHandler()
  await expect(patch({
    query: {},
    body: { notifyJobBooked: true },
  } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can change customer email settings',
  })
  expect(updates).toEqual([])
  expect(tables.every(table => table === 'members')).toBe(true)
})

it('rejects a review URL that is not http or https', async () => {
  const run = await patchHandler()
  await expect(run({
    query: {},
    body: { reviewUrl: 'javascript:alert(1)' },
  } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 400,
  })
  expect(updates).toEqual([])
})

it('refuses a patch aimed at another company', async () => {
  const run = await patchHandler()
  await expect(run({
    query: {},
    body: { orgId: ORG_B, notifyJobFinished: true },
  } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
  expect(updates).toEqual([])
})
