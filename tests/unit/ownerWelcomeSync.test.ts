import { afterAll, afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

const store = new Map<string, string>()
const memory = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: () => null,
  length: 0,
}
const prevNav = globalThis.navigator
const prevLS = globalThis.localStorage
Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true })
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
afterAll(() => {
  Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: prevLS, configurable: true })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function query(result: () => { data: unknown, error: null }) {
  const b: Record<string, unknown> = {}
  const self = () => b
  for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'abortSignal']) b[m] = () => self()
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

function setup(settings: Record<string, unknown>) {
  store.clear()
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [],
    jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1, ...settings },
  } as unknown as SyncState
  const db = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'tok' } } }) },
    from(table: string) {
      if (table === 'organizations') {
        return {
          select: () => query(() => ({ data: { settings, next_quote_number: 1, next_invoice_number: 1 }, error: null })),
          update: () => query(() => ({ data: null, error: null })),
        }
      }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: () => query(() => ({ data: [], error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
  } as unknown as SupabaseClient
  return { sync: new Sync(db, 'org-1', true, state, 'qm.welcome', () => {}, () => {}), state }
}

it('POSTs the welcome from finish even when the settings fingerprint would not match', async () => {
  const post = vi.fn().mockResolvedValue({ done: true })
  vi.stubGlobal('$fetch', post)
  const { sync } = setup({ onboarding: { step: 4, finished: true }, businessName: 'QA' })
  try {
    sync.queueOwnerWelcome()
    await sync.sendOwnerWelcome()
    expect(post).toHaveBeenCalledWith('/api/onboarding/welcome', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok' },
      body: { orgId: 'org-1' },
    })
  } finally {
    sync.stop()
  }
})

it('retries a queued welcome at the end of sync without an exact settings fingerprint', async () => {
  const post = vi.fn().mockResolvedValue({ done: true })
  vi.stubGlobal('$fetch', post)
  const remote = { businessName: 'Remote Name', onboarding: { finished: true } }
  const { sync, state } = setup(remote)
  try {
    await sync.run()
    post.mockClear()
    state.settings.onboarding = { step: 4, finished: true }
    state.settings.businessName = 'Local Name'
    sync.queueOwnerWelcome()
    await sync.run()
    expect(post).toHaveBeenCalled()
  } finally {
    sync.stop()
  }
})
