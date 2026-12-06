import { afterEach, describe, expect, it, vi } from 'vitest'
import { abortSessionFetches, isSessionFetch, sessionAwareFetch } from '../../app/utils/sessionFetch'

afterEach(() => {
  vi.useRealTimers()
})

describe('session fetch', () => {
  it('only treats the auth token and user calls as the session fetch', () => {
    expect(isSessionFetch('https://example.supabase.co/auth/v1/token?grant_type=refresh_token')).toBe(true)
    expect(isSessionFetch('https://example.supabase.co/auth/v1/user')).toBe(true)
    expect(isSessionFetch('https://example.supabase.co/rest/v1/quotes')).toBe(false)
  })

  it('gives up on a hung session refresh and leaves a data request alone', async () => {
    vi.useFakeTimers()
    let dataStarted = false
    const base = ((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/rest/')) dataStarted = true
      return new Promise<Response>(() => {})
    }) as typeof fetch
    const session = sessionAwareFetch(base, 'https://example.supabase.co/auth/v1/token?grant_type=refresh_token')
    const data = sessionAwareFetch(base, 'https://example.supabase.co/rest/v1/quotes')
    const sessionEnded = session.then(() => 'ok', () => 'aborted')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await sessionEnded).toBe('aborted')
    let dataEnded = false
    void data.then(() => { dataEnded = true }, () => { dataEnded = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(dataStarted).toBe(true)
    expect(dataEnded).toBe(false)
    abortSessionFetches()
  })
})