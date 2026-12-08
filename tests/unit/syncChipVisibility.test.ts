import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { createSyncChipClock, ONLINE_PENDING_DELAY_MS, syncChipFor, type SyncChipState } from '../../app/utils/syncChip'

// #170: DevTools "Offline" (and some phones) leave navigator.onLine true while
// fetches fail. Each retry used to paint status "syncing" for the whole
// failing request, and the chip treats that as nothing to show, so
// "Offline · N to upload" disappeared for several seconds at a time.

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

describe('sync chip stays up while offline with pending changes (#170)', () => {
  it('shows the unsynced count during the first attempt, before offline is known', async () => {
    storage()
    let hung = false
    let rejectHang: (e: unknown) => void = () => {}
    const sync = open = new Sync({
      from: () => chain(() => {
        hung = true
        return new Promise((_resolve, reject) => { rejectHang = reject })
      }),
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.chip.sync', () => {}, () => {}, () => true)
    const running = sync.run()
    for (let i = 0; i < 50 && !hung; i++) await Promise.resolve()
    expect(hung).toBe(true)
    expect(sync.status.pending).toBeGreaterThan(0)
    expect(sync.status.state).toBe('syncing')
    // The probe has not finished, so this is not "synced" — but a fast online
    // upload must not paint the chip yet. It appears only after the delay.
    expect(syncChipFor(sync.status)).toBeNull()
    expect(syncChipFor(sync.status, { now: ONLINE_PENDING_DELAY_MS, pendingSince: 0 })).toEqual({
      kind: 'pending', label: `${sync.status.pending} to upload`, icon: 'i-lucide-cloud-upload',
    })
    rejectHang(new TypeError('Failed to fetch'))
    await running
    sync.stop()
  })

  it('keeps "Offline · N to upload" for the whole retry while navigator.onLine stays true', async () => {
    storage()
    let phase: 'fail' | 'hang' = 'fail'
    let hung = false
    let rejectHang: (e: unknown) => void = () => {}
    const sync = open = new Sync({
      from: () => chain(() => {
        if (phase === 'fail') return Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
        hung = true
        return new Promise((_resolve, reject) => { rejectHang = reject })
      }),
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.chip.sync', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBe(1)
    const shown = syncChipFor(sync.status)
    expect(shown).toEqual({ kind: 'offline', label: 'Offline · 1 to upload', icon: 'i-lucide-wifi-off' })

    phase = 'hang'
    const retry = sync.run()
    for (let i = 0; i < 50 && !hung; i++) await Promise.resolve()
    expect(hung).toBe(true)
    // The failing probe is in flight. This used to flip state to "syncing"
    // and the chip went away until the request gave up.
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBe(1)
    expect(syncChipFor(sync.status)).toEqual(shown)

    rejectHang(new TypeError('Failed to fetch'))
    await retry
    expect(sync.status.state).toBe('offline')
    expect(syncChipFor(sync.status)).toEqual(shown)
    sync.stop()
  })

  it('does not leave "N to upload" when push is holding the record back', async () => {
    storage()
    const metaKey = 'qm.chip.hold'
    const empty = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }
    mem.set(metaKey, JSON.stringify({
      first: false, lastPull: {}, rev: {}, role: 'manager', refresh: ['jobs'], synced: empty, settings: '',
    }))
    const state = {
      quotes: [], activity: {}, customers: [], catalog: [], templates: [],
      jobs: [{ id: 'j-new', status: 'scheduled' }],
      invoices: [], equipment: [], photos: [], warranties: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sent: unknown[] = []
    const query = () => {
      const b: Record<string, unknown> = {}
      const self = () => b
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => self()
      b.single = () => Promise.resolve({ data: null, error: null })
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
      return b
    }
    const db = {
      from: () => ({
        upsert: (rows: unknown) => { sent.push(rows); return query() },
        update: () => query(),
        select: () => query(),
      }),
    } as unknown as SupabaseClient
    const sync = open = new Sync(db, 'org', true, state, metaKey, () => {}, () => {}, () => true)
    expect(sync.status.pending).toBeGreaterThan(0)
    expect(sync.status.state).toBe('idle')
    await (sync as unknown as { push: () => Promise<void> }).push()
    expect(sent).toEqual([])
    expect(sync.status.pending).toBeGreaterThan(0)
    expect(sync.status.retrying).toBeFalsy()
    // The delay has already elapsed. The chip still must not say "N to upload".
    expect(syncChipFor(sync.status, { now: ONLINE_PENDING_DELAY_MS, pendingSince: 0 })).toBeNull()

    vi.useFakeTimers()
    let latest = { ...sync.status }
    let shown: SyncChipState | null = null
    const clock = createSyncChipClock({ onFire: () => { shown = clock.show(latest) } })
    shown = clock.show(latest)
    vi.advanceTimersByTime(ONLINE_PENDING_DELAY_MS)
    expect(shown).toBeNull()
    vi.useRealTimers()
    sync.stop()
  })

  it('clears offline once a later sync uploads the pending edit', async () => {
    storage()
    let mode: 'fail' | 'ok' = 'fail'
    const sync = open = new Sync({
      from(table: string) {
        const b: Record<string, unknown> = {}
        const self = () => b
        let writing = false
        for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'range']) b[m] = () => self()
        b.upsert = () => { writing = true; return self() }
        b.update = () => { writing = true; return self() }
        b.abortSignal = () => self()
        b.single = () => mode === 'fail'
          ? Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })
          : Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
        b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const body = writing && table === 'quotes'
            ? { data: [{ id: 'q1', rev: 1 }], error: null }
            : { data: [], error: null }
          return Promise.resolve(body).then(res, rej)
        }
        return b
      },
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.chip.recover', () => {}, () => {}, () => true)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBeGreaterThan(0)
    expect(syncChipFor(sync.status)).toEqual({
      kind: 'offline', label: `Offline · ${sync.status.pending} to upload`, icon: 'i-lucide-wifi-off',
    })

    mode = 'ok'
    await sync.run()
    expect(sync.status.state).toBe('idle')
    expect(sync.status.pending).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
    sync.stop()
  })

  it('drops a false offline when this tab loses the write gate, and keeps a real one', async () => {
    storage()
    let gate = true
    const sync = open = new Sync({
      from: () => chain(() => Promise.resolve({ data: null, error: { message: 'Failed to fetch' } })),
    } as unknown as SupabaseClient, 'org', true, state(), 'qm.chip.gate', () => {}, () => {}, () => gate)

    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(net.onLine).toBe(true)
    gate = false
    await sync.run()
    expect(sync.status.state).toBe('idle')
    expect(syncChipFor(sync.status)).toBeNull()

    gate = true
    net.onLine = false
    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(sync.status.pending).toBeGreaterThan(0)
    const offline = syncChipFor(sync.status)
    expect(offline?.kind).toBe('offline')
    expect(offline?.label).toMatch(/^Offline · /)
    gate = false
    await sync.run()
    expect(sync.status.state).toBe('offline')
    expect(syncChipFor(sync.status)).toEqual(offline)
    sync.stop()
  })
})

function chain(org: () => Promise<unknown>) {
  const b: Record<string, unknown> = {}
  const self = () => b
  b.select = () => self()
  b.eq = () => self()
  b.order = () => self()
  b.limit = () => self()
  b.gte = () => self()
  b.in = () => self()
  b.update = () => self()
  b.upsert = () => self()
  let rejectInFlight: (e: unknown) => void = () => {}
  b.abortSignal = (signal: AbortSignal) => {
    signal.addEventListener('abort', () => rejectInFlight(new DOMException('The operation was aborted.', 'AbortError')))
    return self()
  }
  b.single = () => new Promise((resolve, reject) => {
    rejectInFlight = reject
    org().then(resolve, reject)
  })
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
  return b
}
