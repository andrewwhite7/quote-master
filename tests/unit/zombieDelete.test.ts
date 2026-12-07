import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { resetWriteGate } from '../../app/utils/writeGate'

// A refresh 400 is treated as sign-out and splices the lists empty while a
// sync is already in flight. On dev that sync was not stopped: the pull came
// back 401, a retry 3s later used the new session, and the push soft-deleted
// every synced id that the wipe had removed. Tombstones are not part of that
// path (the collection watchers are removed before the splice).

const mem = new Map<string, string>()
const trace: { step: string, ms: number }[] = []
let current: Sync | null = null

afterEach(() => {
  current?.stop()
  current = null
  resetWriteGate()
  mem.clear()
  trace.splice(0)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function install() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  })
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('window', { __qmSaveTrace: trace })
}

function customers(ids: string[]) {
  return ids.map((id) => ({ id, name: id, createdAt: '2026-12-06T06:08:00.000Z' }))
}

function remember(ids: string[]) {
  const synced = {
    quotes: {}, customers: Object.fromEntries(ids.map((id) => [id, 'fp'])),
    catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {},
  }
  mem.set('qm.z.sync', JSON.stringify({
    first: false,
    lastPull: { customers: '2026-12-06T06:08:00.000Z' },
    synced,
    rev: {},
    settings: '',
  }))
}

function state(ids: string[]): SyncState {
  return {
    quotes: [], activity: {}, customers: customers(ids), catalog: [], templates: [],
    jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

function client(deletes: { table: string, ids: string[] }[], phase: { v: 'hold' | 'session' }, release: { fn: ((v: unknown) => void) | null }) {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {}
      const self = () => b
      let mode: 'read' | 'update' | 'upsert' = 'read'
      let body: { deleted?: boolean } | null = null
      let ids: string[] = []
      for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'abortSignal']) b[m] = () => self()
      b.in = (_col: string, list: string[]) => { ids = list; return self() }
      b.update = (value: { deleted?: boolean }) => { mode = 'update'; body = value; return self() }
      b.upsert = () => { mode = 'upsert'; return self() }
      b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode === 'update') {
          if (body?.deleted === true) deletes.push({ table, ids: [...ids] })
          return Promise.resolve({ data: null, error: null }).then(res, rej)
        }
        if (mode === 'upsert') return Promise.resolve({ data: [], error: null }).then(res, rej)
        if (phase.v === 'hold') return new Promise((resolve) => { release.fn = resolve }).then(res, rej)
        // The retry's new session only has changes since the last pull.
        return Promise.resolve({ data: [], error: null }).then(res, rej)
      }
      return b
    },
  } as unknown as SupabaseClient
}

function start(ids: string[], deletes: { table: string, ids: string[] }[], phase: { v: 'hold' | 'session' }, release: { fn: ((v: unknown) => void) | null }) {
  const s = state(ids)
  current = new Sync(client(deletes, phase, release), 'z', true, s, 'qm.z.sync', () => {}, () => {}, () => true)
  return s
}

describe('a wiped list is not a mass soft-delete', () => {
  it('a refresh 400 wipe during a pull does not soft-delete on the 401 retry', async () => {
    install()
    vi.useFakeTimers()
    const ids = ['c1', 'c2', 'c3', 'c4']
    remember(ids)
    const deletes: { table: string, ids: string[] }[] = []
    const phase: { v: 'hold' | 'session' } = { v: 'hold' }
    const release: { fn: ((v: unknown) => void) | null } = { fn: null }
    const s = start(ids, deletes, phase, release)
    const running = current!.run()
    for (let i = 0; i < 20 && !release.fn; i++) await vi.advanceTimersByTimeAsync(0)
    expect(release.fn).toBeTypeOf('function')
    // Sign-out splices every collection. The sync object still holds this array
    // and its synced ids. No tombstones: nothing called changed().
    s.customers.splice(0)
    release.fn!({ data: null, error: { message: 'JWT expired', code: '401' } })
    await running
    phase.v = 'session'
    await vi.advanceTimersByTimeAsync(3000)
    expect(deletes).toEqual([])
    expect(trace.some((t) => t.step === 'skip-delete:customers:4')).toBe(true)
    const meta = JSON.parse(mem.get('qm.z.sync')!)
    expect(meta.synced.customers).toEqual({})
    expect(meta.lastPull.customers).toBeUndefined()
  })

  it('one tombstone plus a wiped list', async () => {
    install()
    const ids = ['c1', 'c2', 'c3', 'c4']
    remember(ids)
    const deletes: { table: string, ids: string[] }[] = []
    const s = start(ids, deletes, { v: 'session' }, { fn: null })
    // One offline delete records a tombstone. The refresh wipe then empties
    // the list without recording the other three.
    s.customers.splice(s.customers.findIndex((c) => c.id === 'c1'), 1)
    current!.changed()
    s.customers.splice(0)
    await current!.run()
    expect(deletes).toEqual([{ table: 'customers', ids: ['c1'] }])
    const meta = JSON.parse(mem.get('qm.z.sync')!)
    expect(meta.synced.customers.c1).toBeUndefined()
    expect(meta.synced.customers.c2).toBeUndefined()
    expect(meta.lastPull.customers).toBeUndefined()
  })

  it('refuses a soft-delete of more than half the synced rows when nothing was explicitly deleted', async () => {
    install()
    const ids = ['c1', 'c2', 'c3', 'c4']
    remember(ids)
    const deletes: { table: string, ids: string[] }[] = []
    const s = start(ids, deletes, { v: 'session' }, { fn: null })
    s.customers.splice(0, 3)
    await current!.run()
    expect(deletes).toEqual([])
    expect(trace.some((t) => t.step === 'skip-delete:customers:3')).toBe(true)
  })

  it('still soft-deletes when an explicit delete emptied the list', async () => {
    install()
    const ids = ['c1', 'c2', 'c3', 'c4']
    remember(ids)
    const deletes: { table: string, ids: string[] }[] = []
    const s = start(ids, deletes, { v: 'session' }, { fn: null })
    s.customers.splice(0)
    current!.changed()
    await current!.run()
    expect(deletes).toHaveLength(1)
    expect(deletes[0]).toEqual({ table: 'customers', ids })
  })
})
