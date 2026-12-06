import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { saveNotice, Sync, type SyncState } from '../../app/utils/sync'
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
        b.abortSignal = () => self()
        b.single = () => first
          ? new Promise(() => {})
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
})
