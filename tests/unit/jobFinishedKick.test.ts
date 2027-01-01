import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const fetchMock = vi.fn()
vi.stubGlobal('$fetch', fetchMock)

const memory = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => { memory.set(key, value) },
  removeItem: (key: string) => { memory.delete(key) },
})

const { sendJobFinishedNotifications, retryJobFinishedNotifications, JOB_FINISHED_RETRY_MS } = await import('../../app/utils/jobFinishedNotify')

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

beforeEach(() => {
  memory.clear()
})

afterEach(() => {
  fetchMock.mockReset()
  vi.useRealTimers()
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
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('job-finished kick after a local write (#613)', () => {
  it('posts immediately after an upload so a held email can flush, even inside the 10-minute window', async () => {
    fetchMock.mockResolvedValue({ sent: 0, redirected: 0, skipped: 0, held: 0, failed: 0 })
    const db = dbWithSession('token')
    await retryJobFinishedNotifications(db, 'org-write')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await sendJobFinishedNotifications(db, 'org-write', true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('throttled job-finished retry (#609)', () => {
  it('a burst of plain retries posts once, and a remount still sees the persisted stamp', async () => {
    fetchMock.mockResolvedValue({ sent: 0 })
    const db = dbWithSession('token')
    await retryJobFinishedNotifications(db, 'org-retry')
    await retryJobFinishedNotifications(db, 'org-retry')
    await retryJobFinishedNotifications(db, 'org-retry')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(memory.get('qm.jobFinishedKick.org-retry')).toBeTruthy()

    // Remount: in-memory maps are gone, localStorage is not.
    vi.resetModules()
    const again = await import('../../app/utils/jobFinishedNotify')
    await again.retryJobFinishedNotifications(db, 'org-retry')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a later plain sync after the throttle window posts again so a held row can flush', async () => {
    fetchMock.mockResolvedValue({ held: 1 })
    const db = dbWithSession('token')
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T04:30:00.000Z'))
    await retryJobFinishedNotifications(db, 'org-hold')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date(Date.now() + JOB_FINISHED_RETRY_MS - 1))
    await retryJobFinishedNotifications(db, 'org-hold')
    expect(fetchMock).toHaveBeenCalledTimes(1)

    vi.setSystemTime(new Date(Date.now() + 2))
    fetchMock.mockResolvedValue({ sent: 1 })
    await retryJobFinishedNotifications(db, 'org-hold')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
