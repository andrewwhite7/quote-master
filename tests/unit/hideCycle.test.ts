import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { attachWriter, backgroundTab, resumeTab } from '../../app/composables/useStore'
import { claimTab, otherTab, releaseTabLock } from '../../app/utils/tabLock'
import { clearSuspect, isSuspect, resetWriteGate, setWriteStopped, writable } from '../../app/utils/writeGate'

const mem = new Map<string, string>()
const orgRow = { data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null }

afterEach(() => {
  releaseTabLock()
  resetWriteGate()
  otherTab.value = false
  mem.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function installBrowser(visibility: { value: string }, query: { run: () => Promise<unknown> }) {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  })
  vi.stubGlobal('document', {
    get visibilityState() { return visibility.value },
    addEventListener() {},
    removeEventListener() {},
  })
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: {
      query: () => query.run(),
      request(lockName: string, opts: { signal?: AbortSignal } | ((lock: { name: string }) => unknown), cb?: (lock: { name: string }) => unknown) {
        const options = typeof opts === 'function' ? {} : opts
        const callback = (typeof opts === 'function' ? opts : cb)!
        return new Promise((resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          let release: () => void = () => {}
          const released = new Promise<void>((r) => { release = r })
          void Promise.resolve(callback({ name: lockName })).then(() => released).then(resolve, reject)
          void release
        })
      },
    },
  })
}

function db(pushes: { n: number }, pulls: Array<(value: unknown) => void>) {
  const chain = () => {
    const b: Record<string, unknown> = {}
    const self = () => b
    b.select = () => self()
    b.eq = () => self()
    b.order = () => self()
    b.limit = () => self()
    b.gte = () => self()
    b.in = () => self()
    b.abortSignal = () => self()
    b.upsert = () => { pushes.n += 1; return self() }
    b.update = () => { pushes.n += 1; return self() }
    b.single = () => new Promise((resolve) => { pulls.push(resolve) })
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
    return b
  }
  return { from: () => chain() } as unknown as SupabaseClient
}

describe('hide and resume', () => {
  it('a second hide during confirm does not push, and a freeze writes no sync log', async () => {
    const visibility = { value: 'hidden' }
    let releaseQuery: (value: unknown) => void = () => {}
    const query = {
      run: () => Promise.resolve({ held: [{ name: 'qm-cycle', clientId: 'us' }], pending: [] }) as Promise<unknown>,
    }
    installBrowser(visibility, query)
    await claimTab('cycle', { onGranted() {}, onLost() {} })
    await new Promise((r) => setTimeout(r, 0))
    query.run = () => new Promise((resolve) => { releaseQuery = resolve })

    const pushes = { n: 0 }
    const pulls: Array<(value: unknown) => void> = []
    const state = {
      quotes: [{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sync = new Sync(db(pushes, pulls), 'org', true, state, 'qm.cycle.sync', () => {}, () => {}, writable)
    attachWriter(sync, true)
    clearSuspect()
    setWriteStopped(false)

    backgroundTab()
    await new Promise((r) => setTimeout(r, 0))
    expect(isSuspect()).toBe(true)
    expect(pulls.length).toBe(1)

    visibility.value = 'visible'
    const resuming = resumeTab()
    visibility.value = 'hidden'
    backgroundTab()
    const savedAtHide = mem.get('qm.cycle.sync')
    releaseQuery({ held: [{ name: 'qm-cycle', clientId: 'us' }], pending: [] })
    await resuming
    pulls.shift()?.(orgRow)
    await sync.drain()
    expect(pushes.n).toBe(0)
    expect(mem.get('qm.cycle.sync')).toBe(savedAtHide)
    expect(isSuspect()).toBe(true)

    // A hide-time upload that wakes after a multi-second gap does not write the log.
    visibility.value = 'hidden'
    clearSuspect()
    setWriteStopped(false)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    backgroundTab()
    await new Promise((r) => setTimeout(r, 0))
    expect(pulls.length).toBe(1)
    const savedBeforeGap = mem.get('qm.cycle.sync')
    vi.spyOn(Date, 'now').mockImplementation(() => now + 3000)
    pulls.shift()?.(orgRow)
    await sync.drain()
    expect(pushes.n).toBe(0)
    expect(mem.get('qm.cycle.sync')).toBe(savedBeforeGap)
    sync.stop()
  })
})
