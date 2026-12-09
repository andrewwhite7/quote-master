import { afterAll, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  Sync, retryCap, type SyncState,
  RETRY_MAX_MS, RETRY_SERVER_MAX_MS, RETRY_LONG_OFFLINE_MAX_MS, LONG_OFFLINE_AFTER_MS,
} from '../../app/utils/sync'

describe('retry caps (#190)', () => {
  it('uses 12s for network failures', () => {
    expect(RETRY_MAX_MS).toBe(12_000)
    expect(retryCap('network')).toBe(12_000)
    expect(retryCap('network', 10 * 60_000, false)).toBe(12_000)
  })
  it('keeps 60s for server errors and stale-revision retries', () => {
    expect(retryCap('server')).toBe(60_000)
    expect(retryCap('server', 10 * 60_000, true)).toBe(RETRY_SERVER_MAX_MS)
  })
  it('backs off to 30s after a few minutes truly offline', () => {
    expect(retryCap('network', LONG_OFFLINE_AFTER_MS - 1, true)).toBe(12_000)
    expect(retryCap('network', LONG_OFFLINE_AFTER_MS, true)).toBe(RETRY_LONG_OFFLINE_MAX_MS)
  })
})

// scheduleRetry used to return immediately whenever a run ended idle, so a
// quote the server kept skipping (stale revision) stayed dirty forever.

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

function query(result: () => { data: unknown, error: null }) {
  const b: Record<string, unknown> = {}
  const self = () => b
  b.select = () => self()
  b.eq = () => self()
  b.order = () => self()
  b.limit = () => self()
  b.gte = () => self()
  b.in = () => self()
  b.abortSignal = () => self()
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

describe('stale-revision retries', () => {
  it('tries again on the next tick when records are still dirty after the run goes idle', async () => {
    store.clear()
    let quotePulls = 0
    const metaKey = 'qm.org.sync'
    store.set(metaKey, JSON.stringify({
      first: false,
      lastPull: {},
      rev: { quotes: { q1: 1 } },
      synced: {
        quotes: { q1: 'not-the-local-copy' },
        customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {},
      },
      settings: '',
    }))
    const state = {
      quotes: [{ id: 'q1', note: 'mine', number: 1, createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {},
      customers: [],
      catalog: [],
      templates: [],
      jobs: [],
      invoices: [],
      equipment: [],
      photos: [], warranties: [],
      settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const serverRow = {
      id: 'q1',
      data: { id: 'q1', note: 'server', number: 1, createdAt: '2020-01-01T00:00:00.000Z' },
      deleted: false,
      updated_at: '2020-06-01T00:00:00.000Z',
      rev: 2,
      number: 1,
    }

    const db = {
      from(table: string) {
        if (table === 'organizations') {
          return {
            select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })),
            update: () => query(() => ({ data: null, error: null })),
          }
        }
        return {
          select: () => query(() => {
            if (table !== 'quotes') return { data: [], error: null }
            quotePulls++
            return { data: [serverRow], error: null }
          }),
          upsert: () => query(() => {
            const succeed = quotePulls > 4 && table === 'quotes'
            return { data: succeed ? [{ id: 'q1', rev: 3, number: 1 }] : [], error: null }
          }),
          update: () => query(() => ({ data: null, error: null })),
        }
      },
    } as unknown as SupabaseClient

    const sync = new Sync(db, 'org', true, state, metaKey, () => {}, () => {})
    try {
      await sync.run()
      // The upload plus three in-run retries. Still dirty, and the run is idle.
      expect(quotePulls).toBe(4)
      expect(sync.status.state).toBe('idle')
      expect(sync.status.pending).toBeGreaterThan(0)
      await new Promise((r) => setTimeout(r, 50))
      expect(quotePulls).toBeGreaterThan(4)
    } finally {
      sync.stop()
    }
  })

  it('a saveMeta racing stop() writes nothing', () => {
    store.clear()
    const metaKey = 'qm.race.sync'
    const state = {
      quotes: [], activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    let sync!: Sync
    sync = new Sync({} as SupabaseClient, 'org', true, state, metaKey, () => {}, () => { sync.stop() }, () => true)
    sync.persist()
    expect(store.has(metaKey)).toBe(false)
    expect([...store.keys()].filter((k) => k.startsWith('qm.race'))).toEqual([])
  })
})
