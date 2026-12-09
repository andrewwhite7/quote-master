import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { syncChipFor } from '../../app/utils/syncChip'

// #176: a long offline stretch grows the retry wait (3s, 6s, … capped at 12s, #184).
// Coming back online has to drop that wait and upload within about 3s.
// DevTools "Offline" and some phones leave navigator.onLine true and never
// fire "online", so the probe itself has to stay on the short interval.

const mem = new Map<string, string>()
const net = { onLine: true }
let open: Sync | undefined

afterEach(() => {
  open?.stop()
  open = undefined
  mem.clear()
  net.onLine = true
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function storage() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  })
  vi.stubGlobal('navigator', net)
}

function state(): SyncState {
  return {
    quotes: [{ id: 'q1', note: 'garage note', createdAt: '2020-01-01T00:00:00.000Z' }],
    activity: {},
    customers: [],
    catalog: [],
    templates: [],
    jobs: [],
    invoices: [],
    equipment: [],
    photos: [],
    warranties: [],
    settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

function db(mode: { fail: boolean }, fetches: { n: number }) {
  return {
    from(table: string) {
      fetches.n += 1
      const b: Record<string, unknown> = {}
      const self = () => b
      let writing = false
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in']) b[m] = () => self()
      b.update = () => { writing = true; return self() }
      b.upsert = () => { writing = true; return self() }
      b.abortSignal = () => self()
      b.single = () => mode.fail
        ? Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
        : Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode.fail) return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } }).then(res, rej)
        const body = writing && table === 'quotes'
          ? { data: [{ id: 'q1', rev: 1 }], error: null }
          : { data: [], error: null }
        return Promise.resolve(body).then(res, rej)
      }
      return b
    },
  } as unknown as SupabaseClient
}

describe('reconnect resets retry backoff (#176)', () => {
  it('syncs within 15s once the network is back, with no online event and navigator.onLine stuck false (#184)', async () => {
    vi.useFakeTimers()
    storage()
    vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} })
    net.onLine = false
    const mode = { fail: true }
    const fetches = { n: 0 }
    const sync = open = new Sync(db(mode, fetches), 'org', true, state(), 'qm.noevent', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBeGreaterThan(0)

    mode.fail = false
    await vi.advanceTimersByTimeAsync(15_000)
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
  })

  it('syncs within 3s after a long offline stretch when the connection comes back', async () => {
    vi.useFakeTimers()
    storage()
    const online = new Set<() => void>()
    vi.stubGlobal('window', {
      addEventListener(type: string, fn: () => void) {
        if (type === 'online') online.add(fn)
      },
      removeEventListener(type: string, fn: () => void) {
        online.delete(fn)
      },
    })
    net.onLine = false
    const mode = { fail: false }
    const fetches = { n: 0 }
    const sync = open = new Sync(db(mode, fetches), 'org', true, state(), 'qm.reconnect', () => {}, () => {}, () => true)
    expect(online.size).toBe(1)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBeGreaterThan(0)
    expect(fetches.n).toBe(0)
    expect(syncChipFor(sync.status)).toEqual({
      kind: 'offline', label: `Offline · ${sync.status.pending} to upload`, icon: 'i-lucide-wifi-off',
    })

    // Still offline: timed retries probe (and fail) but never grow past 12s.
    mode.fail = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sync.status.state).toBe('offline')

    mode.fail = false
    net.onLine = true
    for (const fn of online) fn()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(fetches.n).toBeGreaterThan(0)
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
  })

  it('probes again within 3s when the browser still says online, so a reconnect uploads without an online event', async () => {
    vi.useFakeTimers()
    storage()
    net.onLine = true
    const mode = { fail: true }
    const fetches = { n: 0 }
    const sync = open = new Sync(db(mode, fetches), 'org', true, state(), 'qm.probe', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    // Long enough that the old backoff would be capped at a minute.
    for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(3_000)
    expect(fetches.n).toBeGreaterThanOrEqual(10)

    mode.fail = false
    const before = fetches.n
    await vi.advanceTimersByTimeAsync(3_000)
    expect(fetches.n).toBeGreaterThan(before)
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
  })

  it('aborts an offline probe that is still in flight and uploads within 3s', async () => {
    vi.useFakeTimers()
    storage()
    net.onLine = true
    let phase: 'fail' | 'hang' | 'ok' = 'fail'
    let rejectHang: (e: unknown) => void = () => {}
    const sync = open = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        let writing = false
        for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in']) b[m] = () => self()
        b.update = () => { writing = true; return self() }
        b.upsert = () => { writing = true; return self() }
        b.abortSignal = (signal: AbortSignal) => {
          signal.addEventListener('abort', () => {
            rejectHang(new DOMException('The operation was aborted.', 'AbortError'))
          })
          return self()
        }
        b.single = () => {
          if (phase === 'fail') return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
          if (phase === 'ok') return Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
          return new Promise((_resolve, reject) => { rejectHang = reject })
        }
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const body = phase === 'ok' && writing && table === 'quotes'
            ? { data: [{ id: 'q1', rev: 1 }], error: null }
            : { data: [], error: null }
          return Promise.resolve(body).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.abort', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    phase = 'hang'
    const hung = sync.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(sync.status.state).toBe('offline')
    phase = 'ok'
    const back = sync.noteOnline()
    await vi.advanceTimersByTimeAsync(3_000)
    await Promise.all([hung, back])
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
  })

  it('backs off a non-network error instead of retrying every 3s', async () => {
    vi.useFakeTimers()
    storage()
    net.onLine = true
    const fetches = { n: 0 }
    const sync = open = new Sync({
      from() {
        fetches.n += 1
        const b: Record<string, unknown> = {}
        const self = () => b
        for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal', 'update', 'upsert']) b[m] = () => self()
        b.single = () => Promise.resolve({ data: null, error: { message: 'permission denied' } })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve({ data: null, error: { message: 'permission denied' } }).then(res, rej)
        return b
      },
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.err176', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('error')
    expect(sync.status.pending).toBeGreaterThan(0)
    const n0 = fetches.n
    // Waits grow 3s, then 6s, then 12s. A 3s probe would have fired on each step.
    await vi.advanceTimersByTimeAsync(2_999)
    expect(fetches.n).toBe(n0)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetches.n).toBeGreaterThan(n0)
    const n1 = fetches.n
    await vi.advanceTimersByTimeAsync(3_000)
    expect(fetches.n).toBe(n1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(fetches.n).toBeGreaterThan(n1)
    const n2 = fetches.n
    await vi.advanceTimersByTimeAsync(6_000)
    expect(fetches.n).toBe(n2)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(fetches.n).toBeGreaterThan(n2)
  })

  it('does not abort an upload already in flight when the connection comes back', async () => {
    vi.useFakeTimers()
    storage()
    net.onLine = true
    let phase: 'fail' | 'push' = 'fail'
    let hung = false
    let sawAbort = false
    let upserts = 0
    let releasePush: (v: unknown) => void = () => {}
    let rejectHang: (e: unknown) => void = () => {}
    const sync = open = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        let writing = false
        for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in']) b[m] = () => self()
        b.update = () => self()
        b.upsert = () => {
          writing = true
          if (table === 'quotes') upserts += 1
          return self()
        }
        b.abortSignal = (signal: AbortSignal) => {
          signal.addEventListener('abort', () => {
            sawAbort = true
            rejectHang(new DOMException('The operation was aborted.', 'AbortError'))
          })
          return self()
        }
        b.single = () => phase === 'fail'
          ? Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
          : Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          if (writing && table === 'quotes' && phase === 'push') {
            hung = true
            return new Promise((resolve, reject) => { releasePush = resolve; rejectHang = reject }).then(res, rej)
          }
          const body = writing && table === 'quotes'
            ? { data: [{ id: 'q1', rev: 1 }], error: null }
            : { data: [], error: null }
          return Promise.resolve(body).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.push176', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    phase = 'push'
    const running = sync.run()
    for (let i = 0; i < 30 && !hung; i++) await vi.advanceTimersByTimeAsync(0)
    expect(hung).toBe(true)
    expect(upserts).toBe(1)
    const back = sync.noteOnline()
    await vi.advanceTimersByTimeAsync(0)
    expect(sawAbort).toBe(false)
    expect(upserts).toBe(1)
    releasePush({ data: [{ id: 'q1', rev: 1 }], error: null })
    await vi.advanceTimersByTimeAsync(0)
    await running
    await back
    expect(sawAbort).toBe(false)
    expect(upserts).toBe(1)
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
  })

  it('clears retrying when a scheduled retry fires after the write gate closes', async () => {
    vi.useFakeTimers()
    storage()
    net.onLine = true
    let gate = true
    const sync = open = new Sync(db({ fail: true }, { n: 0 }), 'org', true, state(), 'qm.gate176', () => {}, () => {}, () => gate)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(sync.status.retrying).toBe(true)
    expect(sync.status.pending).toBeGreaterThan(0)
    gate = false
    await vi.advanceTimersByTimeAsync(3_000)
    expect(sync.status.retrying).toBe(false)
    expect(syncChipFor(sync.status, { now: 4_000, pendingSince: 0 })).toBeNull()
  })
})
