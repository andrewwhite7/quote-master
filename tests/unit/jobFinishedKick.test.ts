import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)

const { sendJobFinishedNotifications } = await import('../../app/utils/jobFinishedNotify')

function dbWithSession(token: string | null, refreshed?: string) {
  return {
    auth: {
      getSession: async () => ({ data: { session: token ? { access_token: token } : null }, error: token ? null : { message: 'no session' } }),
      refreshSession: async () => ({ data: { session: refreshed ? { access_token: refreshed } : null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  } as unknown as SupabaseClient
}

afterEach(() => {
  fetchMock.mockReset()
})

describe('job-finished kick on first sign-in (#593)', () => {
  it('retries once with a refreshed token after a 401', async () => {
    fetchMock
      .mockRejectedValueOnce({ statusCode: 401, data: { statusCode: 401 } })
      .mockResolvedValueOnce({ sent: 0 })
    await sendJobFinishedNotifications(dbWithSession('stale-token', 'fresh-token'), 'org-1', true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer stale-token' } })
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer fresh-token' } })
  })

  it('does not call the route when there is no session yet', async () => {
    await sendJobFinishedNotifications(dbWithSession(null), 'org-2', true)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
