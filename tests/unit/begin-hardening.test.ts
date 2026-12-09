import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import * as store from '../../app/composables/useStore'
const { closeStore, currentSync, initStore, useStore } = store
import type { Membership } from '../../app/composables/useSession'

// Dev crash after #217: an owner whose stored templates or draft quotes have an
// odd shape (no options / no features) crashes begin() inside migrateWarranties.
// The real tab lock swallows an onGranted throw with console.error
// (tabLock.ts:255/337/399), so initStore() resolves and the first page setup
// then throws "useStore() called before sign-in".

vi.mock('../../app/utils/tabLock', async () => {
  const { ref } = await import('vue')
  return {
    otherTab: ref(false),
    // Same shape as the real claimTab: a throw in onGranted is logged, not rethrown.
    claimTab: async (_org: string, hooks: { onGranted: () => void }) => { try { hooks.onGranted() } catch (err) { console.error(err) } return true },
    releaseTabLock: () => {},
    handoffTab: async () => {},
    confirmStillHolder: async () => true,
    tabClaimPending: () => false,
  }
})
vi.mock('../../app/composables/usePhotos', () => ({ startPhotoSync: async () => {}, stopPhotoSync: () => {}, photoPumpSettled: async () => {} }))

const mem = new Map<string, string>()
function stubApp() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) }, clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size },
  })
  vi.stubGlobal('navigator', { onLine: false })
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal', 'update', 'upsert']) b[m] = () => b
  b.single = () => Promise.reject(new Error('offline'))
  b.then = (_r: unknown, rej?: (e: unknown) => unknown) => Promise.reject(new Error('offline')).then(undefined, rej)
  vi.stubGlobal('useSupabaseClient', () => ({ from: () => b, rpc: () => Object.assign(Promise.resolve({ data: [], error: null }), { abortSignal: () => Promise.resolve({ data: [], error: null }) }) }) as unknown as SupabaseClient)
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
}
afterEach(() => { closeStore(); mem.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const owner: Membership = { userId: 'owner-1', email: 'owner-test', orgId: 'org', orgName: 'Org', role: 'owner', displayName: 'Owner' }
const syncMeta = { first: false, lastPull: {}, rev: {}, base: {}, role: 'manager', synced: { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }, settings: '' }
const seed = (key: string, v: unknown) => mem.set('qm.org.owner-1.' + key, JSON.stringify(v))

const shapes: Array<[string, () => void]> = [
  ['a draft quote with no options', () => seed('quotes', [{ id: 'q1', status: 'draft', createdAt: '2020-01-01T00:00:00.000Z', title: 'unsynced edit' }])],
  ['a template with no options', () => seed('templates', [{ id: 't1', name: 'T' }])],
  ['an option with no features and no warranty', () => seed('templates', [{ id: 't1', name: 'T', options: [{ id: 'o1', name: 'Good' }] }])],
  ['a null option', () => seed('quotes', [{ id: 'q1', status: 'draft', createdAt: '2020-01-01T00:00:00.000Z', options: [null] }])],
]

describe('store start-up with an odd stored shape (migrateWarranties guard)', () => {
  for (const [label, put] of shapes) {
    it('starts with ' + label + ' and keeps the record', async () => {
      stubApp()
      mem.set('qm.org.owner-1.sync', JSON.stringify(syncMeta))
      put()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      await initStore(owner)
      // On dev this is a TypeError from onGranted, then useStore() throws.
      expect(err).not.toHaveBeenCalled()
      expect(currentSync()).not.toBeNull()
      const s = useStore().state
      expect([...s.quotes.map((q) => q.id), ...s.templates.map((x) => x.id)].length).toBe(1)
    })
  }
})

describe('begin() failing for another reason (hardening)', () => {
  // A sync log whose synced.quotes is null throws in the Sync constructor, after state is set.
  const badLog = JSON.stringify({ ...syncMeta, synced: { ...syncMeta.synced, quotes: null } })
  const quotes = JSON.stringify([{ id: 'q1', status: 'draft', createdAt: '2020-01-01T00:00:00.000Z', title: 'unsynced edit', options: [] }])

  it('leaves state and sync both null, shows the recoverable flag, and rewrites no stored key', async () => {
    stubApp()
    mem.set('qm.org.owner-1.sync', badLog)
    mem.set('qm.org.owner-1.quotes', quotes)
    const before = new Map(mem)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await initStore(owner)
    expect(err).toHaveBeenCalledTimes(1)
    expect(currentSync()).toBeNull()
    expect(store.storeFailed.value).not.toBe('')
    // state is null as well: a page that still calls useStore() gets the plain "before sign-in" error, not a half-built store.
    expect(() => useStore()).toThrow('called before sign-in')
    // Unsynced edits and the sync log are exactly as they were, nothing wiped or overwritten.
    expect([...mem.entries()]).toEqual([...before.entries()])
  })

  it('does not retry begin() every time refreshMembership calls initStore again, and clears on sign-out', async () => {
    stubApp()
    mem.set('qm.org.owner-1.sync', badLog)
    mem.set('qm.org.owner-1.quotes', quotes)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await initStore(owner)
    await initStore(owner)
    await initStore(owner)
    expect(err).toHaveBeenCalledTimes(1)
    closeStore()
    expect(store.storeFailed.value).toBe('')
  })

  it('a good sign-in after a failed one works', async () => {
    stubApp()
    mem.set('qm.org.owner-1.sync', badLog)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await initStore(owner)
    expect(store.storeFailed.value).not.toBe('')
    closeStore()
    mem.set('qm.org.owner-1.sync', JSON.stringify(syncMeta))
    await initStore(owner)
    expect(currentSync()).not.toBeNull()
    expect(store.storeFailed.value).toBe('')
  })
})

describe('linkUnsavedCustomers skips a missing quote', () => {
  it('does not throw on a null entry and still links the quote after it', () => {
    const quote = { id: 'q-real', status: 'sent', createdAt: '2020-01-01T00:00:00.000Z', customer: { name: 'Jordan Hale' } }
    const s = { quotes: [null, quote], customers: [] } as unknown as Parameters<typeof store.linkUnsavedCustomers>[0]
    expect(() => store.linkUnsavedCustomers(s)).not.toThrow()
    expect(s.customers.some((c) => c.name === 'Jordan Hale')).toBe(true)
    expect(quote.customerId).toBe('c_q-real')
  })
})
