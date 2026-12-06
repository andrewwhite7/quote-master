import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { attachWriter, backgroundTab, resumeTab } from '../../app/composables/useStore'
import { claimTab, holdsTabLock, otherTab, releaseTabLock } from '../../app/utils/tabLock'
import { clearSuspect, isSuspect, resetWriteGate, setWriteHolding, setWriteStopped, writable } from '../../app/utils/writeGate'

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
      jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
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

  it('losing the fallback lock writes nothing after this tab learns it lost', async () => {
    vi.useFakeTimers()
    const writes: { key: string, t: number }[] = []
    let lostAt = 0
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, String(v))
        if (/\.(quotes|customers|sync|settings)$/.test(k)) writes.push({ key: k, t: Date.now() })
      },
      removeItem: (k: string) => { mem.delete(k) },
      clear: () => mem.clear(),
      key: () => null,
      length: 0,
    })
    vi.stubGlobal('document', {
      get visibilityState() { return 'visible' },
      addEventListener() {},
      removeEventListener() {},
    })
    vi.stubGlobal('navigator', { onLine: true })

    const pushes = { n: 0 }
    const pulls: Array<(value: unknown) => void> = []
    const state = {
      quotes: [{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const flush = () => {
      for (const collection of ['quotes', 'customers', 'settings']) {
        localStorage.setItem(`qm.lossorg.${collection}`, '[]')
      }
    }
    const sync = new Sync(db(pushes, pulls), 'lossorg', true, state, 'qm.lossorg.sync', () => {}, flush, writable)
    const claimed = claimTab('lossorg', {
      onGranted() {
        setWriteHolding(true)
        setWriteStopped(false)
        clearSuspect()
      },
      onLost() {
        lostAt = Date.now()
        setWriteHolding(false)
        sync.stop()
      },
    })
    await vi.advanceTimersByTimeAsync(400)
    await claimed
    expect(holdsTabLock()).toBe(true)
    expect(writable()).toBe(true)

    // The same save the app repeats while it still holds the lock, plus a
    // pull that stays in flight until after the heartbeat notices the loss.
    const ticking = setInterval(() => sync.persist(), 200)
    const running = sync.run()
    await vi.advanceTimersByTimeAsync(600)
    expect(pulls.length).toBe(1)

    localStorage.setItem('qm.lossorg.leader', JSON.stringify({ id: 'other-tab', ts: Date.now() }))
    await vi.advanceTimersByTimeAsync(1000)
    clearInterval(ticking)
    expect(lostAt).toBeGreaterThan(0)
    expect(writable()).toBe(false)

    // The pull that was already in flight resolves only after the loss.
    pulls.shift()?.(orgRow)
    await running
    sync.persist()
    await vi.advanceTimersByTimeAsync(400)

    const before = writes.filter((w) => w.t < lostAt).length
    const after = writes.filter((w) => w.t >= lostAt).length
    console.log(`fallback-lock writes before=${before} after=${after} keys=${writes.map((w) => `${w.key}@${w.t}`).join(',')}`)
    expect(before).toBeGreaterThan(0)
    expect(after).toBe(0)
  })
})
