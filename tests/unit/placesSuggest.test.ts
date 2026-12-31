import { afterEach, describe, expect, it, vi } from 'vitest'

describe('address suggestions upstream failure (#595)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('returns unavailable when Places hits a quota or other upstream error', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'test-key-must-not-be-logged')
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota', { status: 429 })))
    const { suggestAddresses } = await import('../../server/utils/google')
    await expect(suggestAddresses('123 Main', 'session-1', 'org')).resolves.toEqual({ suggestions: [], unavailable: true })
    expect(error).toHaveBeenCalled()
    const logged = error.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
    expect(logged).toContain('429')
    expect(logged).not.toContain('test-key-must-not-be-logged')
  })

  it('returns unavailable when Places cannot be reached', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'test-key-must-not-be-logged')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    const { suggestAddresses } = await import('../../server/utils/google')
    await expect(suggestAddresses('123 Main', 'session-1', 'org')).resolves.toEqual({ suggestions: [], unavailable: true })
  })

  it('still returns suggestions when Places answers', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'test-key')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      suggestions: [{ placePrediction: { placeId: 'p1', text: { text: '123 Main St, Garland, TX' } } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
    const { suggestAddresses } = await import('../../server/utils/google')
    await expect(suggestAddresses('123 Main', 'session-1', 'org')).resolves.toEqual({
      suggestions: [{ placeId: 'p1', text: '123 Main St, Garland, TX' }],
    })
  })

  it('reuses a cached Places answer for the same company and query', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'test-key')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      suggestions: [{ placePrediction: { placeId: 'p1', text: { text: '123 Main St, Garland, TX' } } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const { suggestAddresses } = await import('../../server/utils/google')
    await suggestAddresses('123 Main', 'session-1', 'org')
    await suggestAddresses('123 Main', 'session-2', 'org')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
