import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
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
      base: { quotes: { q1: JSON.stringify({ id: 'q1', note: '', number: 1, createdAt: '2020-01-01T00:00:00.000Z' }) } },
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

// Real scheduling path with fake timers (#214). Literal numbers on purpose.
function harness(upsertError: () => unknown) {
  store.clear()
  const metaKey = 'qm.storm.sync'
  store.set(metaKey, JSON.stringify({
    first: false, lastPull: {}, rev: {},
    synced: { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {} },
    settings: '',
  }))
  const state = {
    quotes: [{ id: 'q1', note: 'mine', number: 1, createdAt: '2020-01-01T00:00:00.000Z' }],
    activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const calls: number[] = []
  const db = {
    from(table: string) {
      if (table === 'organizations') {
        return {
          select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })),
          update: () => query(() => ({ data: null, error: null })),
        }
      }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: () => query(() => {
          if (table === 'quotes') calls.push(Date.now())
          const e = table === 'quotes' ? upsertError() : null
          if (e) throw e
          return { data: [], error: null }
        }),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
  } as unknown as SupabaseClient
  const sync = new Sync(db, 'org', true, state, metaKey, () => {}, () => {})
  return { sync, calls, state }
}

describe('server rejection backoff (#214)', () => {
  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true })
  })

  const cases: Array<[string, unknown]> = [
    ['P0001 trigger', { code: 'P0001', message: 'quote number already used', details: '', hint: '' }],
    ['P0001 whose text mentions fetch/network', { code: 'P0001', message: 'could not fetch the network rate', details: '', hint: '' }],
    ['HTTP 500', { code: 'PGRST000', status: 500, message: 'Failed to fetch upstream', details: '', hint: '' }],
  ]
  for (const [label, err] of cases) {
    it(`${label}: gaps climb 3s, 6s, 12s, 24s, 48s, 60s and never storm`, async () => {
      vi.useFakeTimers()
      const { sync, calls } = harness(() => err)
      try {
        await sync.run()
        await vi.advanceTimersByTimeAsync(10 * 60_000)
        const gaps = calls.slice(1).map((t, i) => t - calls[i]!)
        expect(sync.status.state).toBe('error')
        expect(gaps.slice(0, 6)).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000])
        expect(Math.min(...gaps.slice(5))).toBe(60_000)
        // First attempt plus about 10 minutes of backoff, not hundreds.
        expect(calls.length).toBeLessThan(20)
        // The edit is kept for the next attempt, never dropped.
        expect(sync.status.pending).toBeGreaterThan(0)
      } finally {
        sync.stop()
      }
    })
  }

  for (const [label, err] of cases.slice(0, 1).concat([['HTTP 503 status only', { status: 503, message: 'network gateway error' }]])) {
    it(`${label}: re-writing the same state every 500ms does not skip the backoff`, async () => {
      vi.useFakeTimers()
      const { sync, calls } = harness(() => err)
      try {
        await sync.run()
        const start = calls[0]!
        // 5 minutes of a screen calling changed() twice a second, dirty set unchanged.
        for (let i = 0; i < 600; i++) {
          await vi.advanceTimersByTimeAsync(500)
          sync.changed()
        }
        const gaps = calls.slice(1).map((t, i) => t - calls[i]!)
        expect(gaps.slice(0, 6)).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000])
        // Backoff over 5 minutes: 0, 3, 9, 21, 45, 93, 153, 213, 273 s = 9 pushes.
        expect(calls.length).toBeLessThan(15)
        expect(calls.length).toBe(9)
        expect(calls[1]! - start).toBe(3_000)
        expect(sync.status.state).toBe('error')
      } finally {
        sync.stop()
      }
    })
  }

  it('a real new edit during backoff still syncs promptly (1.2s)', async () => {
    vi.useFakeTimers()
    const { sync, calls, state } = harness(() => ({ code: 'P0001', message: 'rejected', details: '', hint: '' }))
    try {
      await sync.run()
      await vi.advanceTimersByTimeAsync(40_000) // next retry is 24s after the 9s one: far off
      const before = calls.length
      expect(before).toBe(4) // pushes at 0, 3, 9, 21 s; the next is due at 45 s
      ;(state.quotes[0] as { note: string }).note = 'edited again'
      sync.changed()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(calls.length).toBe(before)
      await vi.advanceTimersByTimeAsync(300)
      expect(calls.length).toBe(before + 1)
    } finally {
      sync.stop()
    }
  })

  it('a real network failure still retries on the short 3s probe while the browser says online', async () => {
    vi.useFakeTimers()
    const { sync, calls } = harness(() => new TypeError('Failed to fetch'))
    try {
      await sync.run()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(sync.status.state).toBe('offline')
      expect(calls.slice(1).map((t, i) => t - calls[i]!).every((g) => g === 3_000)).toBe(true)
    } finally {
      sync.stop()
    }
  })

  it('long offline: probes go 3s, 6s, 12s, then 12s until 3 minutes, then a steady 30s', async () => {
    vi.useFakeTimers()
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
    const { sync, calls } = harness(() => new TypeError('Failed to fetch'))
    try {
      await sync.run()
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      const start = calls[0] ?? 0
      const late = calls.filter((t) => t - start > 4 * 60_000)
      const gaps = late.slice(1).map((t, i) => t - late[i]!)
      expect(gaps.length).toBeGreaterThan(5)
      expect(gaps.every((g) => g === 30_000)).toBe(true)
      const early = calls.filter((t) => t - start < 150_000)
      expect(early.slice(1).every((t, i) => t - early[i]! <= 12_000)).toBe(true)
    } finally {
      sync.stop()
    }
  })
})
