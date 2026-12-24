import { createError, type H3Event } from 'h3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claimedOfficeOrgId, requireOffice } from '../../server/utils/team'

const ORG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ORG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const { getUser, from } = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser }, from }) }))

let rows: Array<{ org_id: string, role: string, active: boolean }>

beforeEach(() => {
  vi.resetAllMocks()
  rows = [
    { org_id: ORG_A, role: 'owner', active: true },
    { org_id: ORG_B, role: 'admin', active: true },
  ]
  getUser.mockResolvedValue({ data: { user: { id: 'user-1' } }, error: null })
  from.mockImplementation(() => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    }
    return builder
  })
  vi.stubGlobal('getHeader', (event: { headers?: Record<string, string> }, name: string) => {
    if (name === 'authorization') return 'Bearer test-token'
    return event.headers?.[name]
  })
  vi.stubGlobal('getQuery', (event: { query?: Record<string, unknown> }) => event.query ?? {})
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'mock' } }, supabase: { secretKey: 'mock' } }))
})
afterEach(() => { vi.unstubAllGlobals() })

it('uses the earliest active office membership when no company is named', async () => {
  await expect(requireOffice({ query: {} } as H3Event)).resolves.toMatchObject({ orgId: ORG_A, role: 'owner' })
})

it('opens the named company when the caller is an owner or admin there', async () => {
  await expect(requireOffice({ query: { orgId: ORG_B } } as H3Event)).resolves.toMatchObject({ orgId: ORG_B, role: 'admin' })
})

it('reads the company from the POST body', async () => {
  vi.stubGlobal('readBody', async () => ({ orgId: ORG_B }))
  await expect(requireOffice({ query: {} } as H3Event)).resolves.toMatchObject({ orgId: ORG_B, role: 'admin' })
})

it('rejects a company the caller does not belong to', async () => {
  await expect(requireOffice({ query: { orgId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' } } as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
})

it('rejects a non-UUID company id instead of falling back to the oldest membership', async () => {
  await expect(requireOffice({ query: { orgId: 'not-a-company' } } as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
})

it('reads a claimed company from the x-org-id header when the query has none', async () => {
  await expect(claimedOfficeOrgId({ query: {}, headers: { 'x-org-id': 'not-a-uuid' } } as unknown as H3Event)).resolves.toBe('not-a-uuid')
})

it('rejects a non-UUID x-org-id header instead of falling back to the oldest membership', async () => {
  await expect(requireOffice({ query: {}, headers: { 'x-org-id': 'not-a-uuid' } } as unknown as H3Event)).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'That company is not yours',
  })
})

it('rejects a tech in the named company', async () => {
  rows = [
    { org_id: ORG_A, role: 'owner', active: true },
    { org_id: ORG_B, role: 'tech', active: true },
  ]
  await expect(requireOffice({ query: { orgId: ORG_B } } as H3Event, 'Only owners and admins can view reports')).rejects.toMatchObject({
    statusCode: 403,
    statusMessage: 'Only owners and admins can view reports',
  })
})
