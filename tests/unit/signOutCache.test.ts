import { afterEach, describe, expect, it, vi } from 'vitest'
import { isUserSigningOut, useSession } from '../../app/composables/useSession'
import { closeStore } from '../../app/composables/useStore'
import { authHostUnreachable, boundedFetch, noteReachable } from '../../app/utils/boundedFetch'
import { shouldWipeOnSignedOut } from '../../app/utils/signedOut'

const ORG = 'org-1'
const USER = 'user-a'
const TEAM_KEY = `qm.${ORG}.team`
const TEAM = JSON.stringify([{ userId: USER, name: 'Pat', email: 'pat@example.com', role: 'owner' }])

const mem = new Map<string, string>()

function stubStorage() {
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  }
  vi.stubGlobal('localStorage', storage)
}

function seedCaches() {
  mem.set(TEAM_KEY, TEAM)
  mem.set(`qm.${ORG}.recentPicks`, '["springs"]')
  mem.set(`qm.billing.${ORG}`, '{"savedAt":"2026-01-01T00:00:00.000Z","row":{"comped":false}}')
  mem.set('qm.membership', JSON.stringify({ userId: USER, orgId: ORG, email: 'pat@example.com', orgName: 'Sandbox', role: 'owner', displayName: 'Pat' }))
  mem.set(`qm.logoUpload.${ORG}.${USER}`, '{}')
  mem.set(`qm.gs.hidden.${USER}.${ORG}`, '1')
  mem.set(`qm.${ORG}.${USER}.quotes`, '[]')
  mem.set('qm.lastEmail', 'pat@example.com')
  mem.set('sf-color-mode', 'dark')
  mem.set('sf-sidebar', 'open')
}

afterEach(() => {
  closeStore()
  mem.clear()
  noteReachable()
  vi.unstubAllGlobals()
})

describe('sign-out clears org caches (#394)', () => {
  it('removes qm.<org>.team and other org caches, and keeps color mode', async () => {
    stubStorage()
    seedCaches()
    vi.stubGlobal('useSupabaseClient', () => ({
      auth: { signOut: async () => ({ error: null }) },
    }))

    await useSession().signOut()

    expect(mem.has(TEAM_KEY)).toBe(false)
    expect(mem.has(`qm.${ORG}.recentPicks`)).toBe(false)
    expect(mem.has(`qm.billing.${ORG}`)).toBe(false)
    expect(mem.has('qm.membership')).toBe(false)
    expect(mem.has(`qm.logoUpload.${ORG}.${USER}`)).toBe(false)
    expect(mem.has(`qm.gs.hidden.${USER}.${ORG}`)).toBe(false)
    expect(mem.get('sf-color-mode')).toBe('dark')
    expect(mem.get('sf-sidebar')).toBe('open')
    expect(mem.get('qm.lastEmail')).toBe('pat@example.com')
  })

  it('a wipe on real sign-out also drops the team list', () => {
    stubStorage()
    seedCaches()
    closeStore(true)
    expect(mem.has(TEAM_KEY)).toBe(false)
    expect(mem.has(`qm.${ORG}.recentPicks`)).toBe(false)
    expect(mem.get('sf-color-mode')).toBe('dark')
  })

  it('a failed or unreachable session refresh does not clear org caches', async () => {
    stubStorage()
    seedCaches()
    const base = (async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof fetch
    await expect(boundedFetch(base, 'https://abc.supabase.co/auth/v1/token?grant_type=refresh_token')).rejects.toThrow(TypeError)
    expect(authHostUnreachable()).toBe(true)
    expect(isUserSigningOut()).toBe(false)

    // Same gate as the session plugin: an unreachable SIGNED_OUT is not a sign-out.
    if (shouldWipeOnSignedOut(isUserSigningOut(), authHostUnreachable())) closeStore(true)

    expect(mem.get(TEAM_KEY)).toBe(TEAM)
    expect(mem.get(`qm.${ORG}.recentPicks`)).toBe('["springs"]')
    expect(mem.has(`qm.billing.${ORG}`)).toBe(true)
    expect(mem.has('qm.membership')).toBe(true)
    expect(mem.get(`qm.${ORG}.${USER}.quotes`)).toBe('[]')
    expect(mem.get('sf-color-mode')).toBe('dark')
  })
})
