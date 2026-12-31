import { afterEach, describe, expect, it, vi } from 'vitest'

describe('address suggestions upstream failure (#595)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('returns no suggestions when Places fails, instead of throwing', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'test-key')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('quota', { status: 429 })))
    const { suggestAddresses } = await import('../../server/utils/google')
    await expect(suggestAddresses('123 Main', 'session-1', 'org')).resolves.toEqual([])
  })
})
