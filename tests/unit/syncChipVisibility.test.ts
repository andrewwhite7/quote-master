import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { syncChipFor } from '../../app/utils/syncChip'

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
    expect(syncChipFor(sync.status)).toEqual({
      kind: 'offline', label: `${sync.status.pending} to upload`, icon: 'i-lucide-cloud-upload',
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
