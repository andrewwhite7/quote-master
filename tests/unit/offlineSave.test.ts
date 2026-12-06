import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { SAVED_UPLOADING, saveNotice, settledWithin, Sync, type SyncState } from '../../app/utils/sync'
import { resetWriteGate } from '../../app/utils/writeGate'

const mem = new Map<string, string>()
const net = { onLine: true }
const OFFLINE = 'Saved on this device. It uploads when there\'s signal.'

afterEach(() => {
  resetWriteGate()
  mem.clear()
  net.onLine = true
  vi.unstubAllGlobals()
  vi.useRealTimers()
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
    quotes: [{ id: 'q1', note: 'offline note', createdAt: '2020-01-01T00:00:00.000Z' }],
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

/** First organizations read hangs until its abort signal fires. Later reads are empty. */
function db() {
  let hung = false
  let rejectHang: (e: unknown) => void = () => {}
  const hang = new Promise((_resolve, reject) => { rejectHang = reject })
  const chain = () => {
    const b: Record<string, unknown> = {}
    const self = () => b
    let signal: AbortSignal | undefined
    const failIfAborted = () => {
      if (!signal) return
      const abort = () => rejectHang(new DOMException('The operation was aborted.', 'AbortError'))
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort)
    }
    b.select = () => self()
    b.eq = () => self()
    b.order = () => self()
    b.limit = () => self()
    b.gte = () => self()
    b.in = () => self()
    b.abortSignal = (s: AbortSignal) => { signal = s; failIfAborted(); return self() }
    b.single = () => {
      if (!hung) { hung = true; return hang }
      return Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
    }
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
    return b
  }
  return { from: () => chain() } as unknown as SupabaseClient
}

function syncFor(s: SyncState) {
  const flush = () => { mem.set('qm.off.quotes', JSON.stringify(s.quotes)) }
  return new Sync(db(), 'off', true, s, 'qm.off.sync', () => {}, flush, () => true)
}

describe('offline save', () => {
  it('an offline save persists locally and does not say Saved', async () => {
    storage()
    net.onLine = false
    const s = state()
    const sync = syncFor(s)
    const started = Date.now()
    sync.persist()
    await sync.run()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(saveNotice(sync.status.state)).toBe(OFFLINE)
    expect(sync.status.state).not.toBe('idle')
    expect(mem.get('qm.off.quotes')).toContain('offline note')
    expect(sync.hasLocalEdits('quotes', s.quotes[0]!)).toBe(true)
    sync.stop()
  })

  it('a save during an in-flight sync goes offline without waiting out the fetch', async () => {
    storage()
    const s = state()
    const sync = syncFor(s)
    const running = sync.run()
    await Promise.resolve()
    s.quotes[0]!.note = 'offline note'
    sync.persist()
    net.onLine = false
    const started = Date.now()
    await sync.run()
    await running
    expect(Date.now() - started).toBeLessThan(1000)
    expect(saveNotice(sync.status.state)).toBe(OFFLINE)
    expect(sync.status.state).not.toBe('idle')
    expect(mem.get('qm.off.quotes')).toContain('offline note')
    expect(sync.hasLocalEdits('quotes', s.quotes[0]!)).toBe(true)
    sync.stop()
  })

  it('an offline save during an in-flight upload keeps the offline notice and schedules a retry', async () => {
    vi.useFakeTimers()
    storage()
    const s = state()
    s.quotes[0]!.note = 'before'
    let release: (value: unknown) => void = () => {}
    let calls = 0
    let held = false
    const sync = new Sync({
      from(table: string) {
        calls += 1
        const b: Record<string, unknown> = {}
        const self = () => b
        b.select = () => self()
        b.eq = () => self()
        b.order = () => self()
        b.limit = () => self()
        b.gte = () => self()
        b.in = () => self()
        b.abortSignal = () => self()
        b.update = () => self()
        let uploading = false
        b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
        b.upsert = () => { uploading = true; return self() }
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          // The quote upload is already in flight, with a snapshot of the old note.
          if (table === 'quotes' && uploading && !held) {
            held = true
            return new Promise((resolve) => { release = resolve }).then(res, rej)
          }
          return Promise.resolve({ data: [], error: null }).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'off', true, s, 'qm.off.sync', () => {}, () => { mem.set('qm.off.quotes', JSON.stringify(s.quotes)) }, () => true)
    const running = sync.run()
    for (let i = 0; i < 20 && !held; i++) await vi.advanceTimersByTimeAsync(0)
    expect(held).toBe(true)
    s.quotes[0]!.note = 'offline note'
    sync.persist()
    net.onLine = false
    const joined = sync.run()
    release({ data: [{ id: 'q1', rev: 1 }], error: null })
    await vi.advanceTimersByTimeAsync(0)
    await running
    await joined
    expect(saveNotice(sync.status.state)).toBe(OFFLINE)
    expect(sync.hasLocalEdits('quotes', s.quotes[0]!)).toBe(true)
    const reads = calls
    net.onLine = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(calls).toBeGreaterThan(reads)
    sync.stop()
  })

  it('an already-offline save does not wait for a session fetch the abort cannot cancel', async () => {
    vi.useFakeTimers()
    storage()
    const s = state()
    let calls = 0
    const sync = new Sync({
      from() {
        calls += 1
        const b: Record<string, unknown> = {}
        const self = () => b
        const first = calls === 1
        b.select = () => self()
        b.eq = () => self()
        b.order = () => self()
        b.limit = () => self()
        b.gte = () => self()
        b.in = () => self()
        let rejectHang: (e: unknown) => void = () => {}
        const hang = new Promise((_resolve, reject) => { rejectHang = reject })
        b.abortSignal = (signal: AbortSignal) => {
          if (first) signal.addEventListener('abort', () => rejectHang(new DOMException('Aborted', 'AbortError')))
          return self()
        }
        b.single = () => first
          ? hang
          : Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
        return b
      },
    } as unknown as SupabaseClient, 'off', true, s, 'qm.off.sync', () => {}, () => { mem.set('qm.off.quotes', JSON.stringify(s.quotes)) }, () => true)
    void sync.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toBe(1)
    net.onLine = false
    sync.persist()
    await sync.run()
    expect(saveNotice(sync.status.state)).toBe(OFFLINE)
    expect(mem.get('qm.off.quotes')).toContain('offline note')
    expect(sync.hasLocalEdits('quotes', s.quotes[0]!)).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    net.onLine = true
    await vi.advanceTimersByTimeAsync(3_000)
    expect(calls).toBeGreaterThan(1)
    sync.stop()
  })

  it('a slow pull still finishes', async () => {
    storage()
    const s = state()
    const sync = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        b.select = () => self()
        b.eq = () => self()
        b.order = () => self()
        b.limit = () => self()
        b.gte = () => self()
        b.in = () => self()
        let uploading = false
        b.abortSignal = () => self()
        b.upsert = () => { uploading = true; return self() }
        b.update = () => self()
        b.single = () => new Promise((resolve) => {
          setTimeout(() => resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null }), 12_000)
        })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const body = uploading && table === 'quotes'
            ? { data: [{ id: 'q1', rev: 1 }], error: null }
            : { data: [], error: null }
          return Promise.resolve(body).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'off', true, s, 'qm.off.sync', () => {}, () => {}, () => true)
    const running = sync.run()
    await running
    expect(sync.status.state).toBe('idle')
    sync.stop()
  }, 20_000)

  it('offline during a later push keeps rev and synced for rows already accepted', async () => {
    storage()
    const s = state()
    s.jobs = [{ id: 'j1', createdAt: '2020-01-01T00:00:00.000Z' }] as unknown as SyncState['jobs']
    mem.set('qm.off.sync', JSON.stringify({
      first: false,
      lastPull: {},
      rev: { quotes: { q1: 1 }, jobs: { j1: 1 } },
      synced: {
        quotes: { q1: 'old-quote' }, jobs: { j1: 'old-job' },
        customers: {}, catalog_items: {}, templates: {}, invoices: {}, equipment: {}, photos: {},
      },
      settings: '',
    }))
    let rejectJob: (e: unknown) => void = () => {}
    const jobHang = new Promise((_resolve, reject) => { rejectJob = reject })
    const sync = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        let uploading = false
        b.select = () => self()
        b.eq = () => self()
        b.order = () => self()
        b.limit = () => self()
        b.gte = () => self()
        b.in = () => self()
        b.update = () => self()
        b.upsert = () => { uploading = true; return self() }
        b.abortSignal = (signal: AbortSignal) => {
          if (table === 'jobs') signal.addEventListener('abort', () => rejectJob(new DOMException('Aborted', 'AbortError')))
          return self()
        }
        b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          if (uploading && table === 'quotes') return Promise.resolve({ data: [{ id: 'q1', rev: 9 }], error: null }).then(res, rej)
          if (uploading && table === 'jobs') return jobHang.then(res, rej)
          return Promise.resolve({ data: [], error: null }).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'off', true, s, 'qm.off.sync', () => {}, () => { mem.set('qm.off.quotes', JSON.stringify(s.quotes)) }, () => true)
    const running = sync.run()
    await new Promise((r) => setTimeout(r, 20))
    net.onLine = false
    sync.noteOffline()
    await running
    const meta = JSON.parse(mem.get('qm.off.sync') || '{}')
    expect(meta.rev.quotes.q1).toBe(9)
    expect(meta.synced.quotes.q1).not.toBe('old-quote')
    expect(meta.rev.jobs.j1).toBe(1)
    expect(sync.hasLocalEdits('jobs', s.jobs[0]!)).toBe(true)
    expect(sync.status.state).toBe('offline')
    sync.stop()
  })

  it('a 10s auth refresh still finishes the sync, and the toast does not wait', async () => {
    storage()
    const s = state()
    let waited = false
    const sync = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        let uploading = false
        b.select = () => self()
        b.eq = () => self()
        b.order = () => self()
        b.limit = () => self()
        b.gte = () => self()
        b.in = () => self()
        b.abortSignal = () => self()
        b.upsert = () => { uploading = true; return self() }
        b.update = () => self()
        b.single = () => {
          if (waited) return Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
          waited = true
          return new Promise((resolve) => {
            setTimeout(() => resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null }), 10_000)
          })
        }
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const body = uploading && table === 'quotes'
            ? { data: [{ id: 'q1', rev: 1 }], error: null }
            : { data: [], error: null }
          return Promise.resolve(body).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'off', true, s, 'qm.off.sync', () => {}, () => {}, () => true)
    const done = sync.run()
    const started = Date.now()
    expect(await settledWithin(done)).toBe(false)
    expect(Date.now() - started).toBeLessThan(3_000)
    expect(SAVED_UPLOADING).toBe('Saved on this device. Uploading now.')
    await done
    expect(sync.status.state).toBe('idle')
    sync.stop()
  }, 20_000)
})
