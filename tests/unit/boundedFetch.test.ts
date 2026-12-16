import { expect, it } from 'vitest'
import { boundedFetch, isUnreachable, missingAuthResult, shouldBoundSupabaseFetch } from '../../app/utils/boundedFetch'

it('bounds Supabase auth and REST, not storage or other hosts', () => {
  expect(shouldBoundSupabaseFetch('https://abc.supabase.co/auth/v1/token')).toBe(true)
  expect(shouldBoundSupabaseFetch('https://abc.supabase.co/rest/v1/company_billing')).toBe(true)
  expect(shouldBoundSupabaseFetch('https://abc.supabase.co/storage/v1/object/logos/a.png')).toBe(false)
  expect(shouldBoundSupabaseFetch('https://example.com/auth/v1/token')).toBe(false)
})

it('treats a dropped connection as unreachable and a rejected token as not', () => {
  expect(isUnreachable(Object.assign(new TypeError('Failed to fetch'), { status: 0 }))).toBe(true)
  expect(isUnreachable({ name: 'AuthRetryableFetchError', message: 'HTTP 503', status: 503 })).toBe(true)
  expect(isUnreachable({ name: 'AbortError', message: 'The operation was aborted' })).toBe(true)
  expect(isUnreachable({ name: 'AuthApiError', message: 'invalid claim', status: 401 })).toBe(false)
  expect(isUnreachable({ name: 'AuthApiError', message: 'Your session expired. Sign in again.', status: 401 })).toBe(false)
})

it('opens from cache when the host is blocked, and shows retry when nothing is saved', () => {
  const network = { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 }
  expect(missingAuthResult(false, true, network)).toEqual({ useCache: true, reachError: false })
  expect(missingAuthResult(false, false, network)).toEqual({ useCache: false, reachError: true })
  expect(missingAuthResult(false, true, null)).toEqual({ useCache: false, reachError: false })
  expect(missingAuthResult(true, false, { name: 'AuthApiError', message: 'invalid', status: 401 })).toEqual({ useCache: false, reachError: false })
})

it('turns a hung Supabase request into a fetch failure and leaves other requests alone', async () => {
  const calls: Array<RequestInit | undefined> = []
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init)
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!url.includes('supabase.co')) return new Response('ok')
    return await new Promise<Response>((_resolve, reject) => {
      const fail = () => reject(new DOMException('The operation was aborted', 'AbortError'))
      if (init?.signal?.aborted) { fail(); return }
      init?.signal?.addEventListener('abort', fail)
    })
  }) as typeof fetch

  await expect(boundedFetch(base, 'https://abc.supabase.co/auth/v1/user', undefined, 15)).rejects.toThrow(/Failed to fetch/)
  const refresh = await boundedFetch(base, 'https://abc.supabase.co/auth/v1/token?grant_type=refresh_token', undefined, 15)
  expect(refresh.status).toBe(400)
  expect(await refresh.json()).toMatchObject({ msg: 'Failed to fetch' })
  const other = await boundedFetch(base, 'https://example.com/ok', undefined, 15)
  expect(other).toBeInstanceOf(Response)
  expect(calls[2]?.signal).toBeUndefined()
})
