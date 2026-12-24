import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const closeStore = vi.fn()
const initStore = vi.fn(async () => {})
const flushPendingSaves = vi.fn(async () => {})
vi.mock('../../app/composables/useStore', () => ({ closeStore, initStore, flushPendingSaves }))
vi.mock('~/composables/useStore', () => ({ closeStore, initStore, flushPendingSaves }))

const USER = 'user-1'
const ORG_A = 'org-old'
const ORG_B = 'org-new'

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

function row(orgId: string, name: string, role: 'owner' | 'admin' | 'tech' = 'admin') {
  return {
    org_id: orgId,
    role,
    email: 'pat@example.com',
    display_name: 'Pat',
    active: true,
    organizations: { name, settings: { onboardedAt: '2026-01-01' } },
  }
}

function stubSupabase(rows: unknown[]) {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    abortSignal: async () => ({ data: rows, error: null }),
  }
  vi.stubGlobal('useSupabaseClient', () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: USER, email: 'pat@example.com' }, access_token: 'tok' } }, error: null }),
      signOut: async () => ({ error: null }),
    },
    from: () => query,
  }))
}

beforeEach(() => {
  mem.clear()
  stubStorage()
  vi.stubGlobal('navigator', { onLine: true })
  closeStore.mockClear()
  initStore.mockClear()
  flushPendingSaves.mockClear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('useSession multi-company', () => {
  it('loads every active membership and prefers the invite org', async () => {
    stubSupabase([row(ORG_A, 'Oldest Co', 'owner'), row(ORG_B, 'Invited Co', 'tech')])
    const { useSession } = await import('../../app/composables/useSession')
    const { session, load } = useSession()
    const member = await load({ afterSignIn: true, preferredOrgId: ORG_B })
    expect(member?.orgId).toBe(ORG_B)
    expect(session.memberships.map((m) => m.orgId)).toEqual([ORG_A, ORG_B])
    expect(mem.get('qm.activeOrgId')).toBe(ORG_B)
    expect(JSON.parse(mem.get('qm.membership') || 'null').orgId).toBe(ORG_B)
  })

  it('keeps the stored company on a later refresh', async () => {
    mem.set('qm.activeOrgId', ORG_B)
    stubSupabase([row(ORG_A, 'Oldest Co', 'owner'), row(ORG_B, 'Invited Co')])
    const { useSession } = await import('../../app/composables/useSession')
    const member = await useSession().load()
    expect(member?.orgId).toBe(ORG_B)
  })

  it('falls back to the oldest membership when nothing else matches', async () => {
    stubSupabase([row(ORG_A, 'Oldest Co', 'owner'), row(ORG_B, 'Invited Co')])
    const { useSession } = await import('../../app/composables/useSession')
    const member = await useSession().load()
    expect(member?.orgId).toBe(ORG_A)
  })

  it('switches company, persists the choice, and reopens the store', async () => {
    stubSupabase([row(ORG_A, 'Oldest Co', 'owner'), row(ORG_B, 'Invited Co')])
    const { useSession } = await import('../../app/composables/useSession')
    const api = useSession()
    await api.load()
    const next = await api.switchOrg(ORG_B)
    expect(next?.orgId).toBe(ORG_B)
    expect(api.session.member?.orgName).toBe('Invited Co')
    expect(mem.get('qm.activeOrgId')).toBe(ORG_B)
    expect(flushPendingSaves).toHaveBeenCalledOnce()
    expect(flushPendingSaves.mock.invocationCallOrder[0]).toBeLessThan(closeStore.mock.invocationCallOrder[0]!)
    expect(closeStore).toHaveBeenCalledWith(false)
    expect(initStore).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG_B }))
  })

  it('ignores a switch to a company this account is not on', async () => {
    stubSupabase([row(ORG_A, 'Oldest Co', 'owner')])
    const { useSession } = await import('../../app/composables/useSession')
    const api = useSession()
    await api.load()
    const next = await api.switchOrg(ORG_B)
    expect(next?.orgId).toBe(ORG_A)
    expect(initStore).not.toHaveBeenCalled()
  })
})
