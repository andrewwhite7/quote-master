import { createError, type H3Event } from 'h3'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { caller } from '../../server/utils/team'

const { getUser, from } = vi.hoisted(() => ({ getUser: vi.fn(), from: vi.fn() }))
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth: { getUser }, from }) }))
const event = {} as H3Event

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('getHeader', () => 'Bearer test-token')
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('useRuntimeConfig', () => ({ public: { supabase: { url: 'mock' } }, supabase: { secretKey: 'mock' } }))
})
afterEach(() => { vi.unstubAllGlobals() })

it.each([{ status: 401 }, { status: 403 }, { code: 'session_not_found' }])('rejects invalid sessions without retrying %o', async (error) => {
  getUser.mockResolvedValue({ data: { user: null }, error })
  await expect(caller(event, 'sandbox')).rejects.toMatchObject({ statusCode: 401 })
  expect(getUser).toHaveBeenCalledTimes(1)
  expect(from).not.toHaveBeenCalled()
})

it('returns 503 after two timeouts', async () => {
  getUser.mockRejectedValue(new Error('timeout'))
  await expect(caller(event, 'sandbox')).rejects.toMatchObject({ statusCode: 503, statusMessage: expect.stringContaining('try again') })
  expect(getUser).toHaveBeenCalledTimes(2)
  expect(from).not.toHaveBeenCalled()
})

it('checks membership after a transient error clears', async () => {
  const user = { id: 'owner' }
  getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 502 } })
    .mockResolvedValueOnce({ data: { user }, error: null })
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: { active: true, role: 'owner' } }),
  }
  from.mockReturnValue(query)
  await expect(caller(event, 'sandbox')).resolves.toEqual({ user, role: 'owner' })
  expect(getUser).toHaveBeenCalledTimes(2)
  expect(from).toHaveBeenCalledWith('members')
})
