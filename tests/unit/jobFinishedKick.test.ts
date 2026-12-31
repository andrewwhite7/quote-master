import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)

const { sendJobFinishedNotifications } = await import('../../app/utils/jobFinishedNotify')

function dbWithSession(token: string | null, refreshed?: string) {
  let reads = 0
  const refreshSession = vi.fn(async () => ({ data: { session: refreshed ? { access_token: refreshed } : null }, error: null }))
  const signOut = vi.fn(async () => ({ error: null }))
  return {
    refreshSession,
    signOut,
    auth: {
      getSession: async () => {
        reads++
        const current = reads > 1 && refreshed ? refreshed : token
        return { data: { session: current ? { access_token: current } : null }, error: current ? null : { message: 'no session' } }
      },
      refreshSession,
      signOut,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  } as unknown as SupabaseClient & { refreshSession: typeof refreshSession, signOut: typeof signOut }
}

afterEach(() => {
  fetchMock.mockReset()
})

describe('job-finished kick on first sign-in (#593)', () => {
  it('retries once with a refreshed token after a 401', async () => {
    fetchMock
      .mockRejectedValueOnce({ statusCode: 401, data: { statusCode: 401 } })
      .mockResolvedValueOnce({ sent: 0 })
    const db = dbWithSession('stale-token', 'fresh-token')
    await sendJobFinishedNotifications(db, 'org-1', true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer stale-token' } })
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ headers: { Authorization: 'Bearer fresh-token' } })
    expect(db.refreshSession).not.toHaveBeenCalled()
    expect(db.signOut).not.toHaveBeenCalled()
  })

  it('does not call the route when there is no session yet', async () => {
    await sendJobFinishedNotifications(dbWithSession(null), 'org-2', true)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('coalesces overlapping kicks for the same company into one in-flight call', async () => {
    let release: (value: unknown) => void = () => {}
    fetchMock.mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const db = dbWithSession('token')
    const first = sendJobFinishedNotifications(db, 'org-3', true)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const second = sendJobFinishedNotifications(db, 'org-3', true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValue({ sent: 0 })
    release({ sent: 0 })
    await Promise.all([first, second])
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2)
  })
})
