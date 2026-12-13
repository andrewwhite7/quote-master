import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { planWarrantyBackfill, reconcileWarrantyState, warrantyIdForJob } from '../../app/utils/warranty'

// rebuildBases() restores the merge base of a clean record after a restart.
// It must not trust a copy that is tech-captured or waiting for a full refresh,
// or a sanitized tech copy ($0 prices) becomes the base for an owner edit.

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
beforeEach(() => store.clear())

const KEY = 'qm.org.sync'
const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }
const quote = (price: number, note = '') => ({ id: 'q1', number: 7, note, customer: { name: 'Pat' }, options: [{ id: 'o1', items: [{ id: 'l1', name: 'Spring', qty: 1, price }] }] })

function emptyState(quotes: unknown[]): SyncState {
  return {
    quotes, activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

function fingerprint(x: unknown) {
  const probe = new Sync({} as SupabaseClient, 'org', false, emptyState([]), 'probe', () => {})
  return (probe as unknown as { fpOf: (v: unknown) => string }).fpOf(x)
}

/** Write a log in which q1 (rev 3) is clean, then open it as an owner. */
function openOwner(log: Record<string, unknown>, local: unknown, db: SupabaseClient = {} as SupabaseClient) {
  store.set(KEY, JSON.stringify({
    first: false, lastPull: { quotes: 'x' }, rev: { quotes: { q1: 3 } }, settings: '',
    synced: { ...emptySynced, quotes: { q1: fingerprint(local) } }, ...log,
  }))
  const state = emptyState([local])
  const notes: string[] = []
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notes.push(m))
  return { sync, state, notes }
}
const hasBase = (s: Sync) => (s as unknown as { bases: Map<string, string> }).bases.has('quotes:q1')

describe('rebuildBases', () => {
  it('rebuilds the base of a clean record (control)', () => {
    const { sync } = openOwner({ role: 'manager' }, quote(500))
    expect(hasBase(sync)).toBe(true)
  })

  it('skips a table waiting for a full refresh (meta.refresh)', () => {
    const { sync } = openOwner({ role: 'manager', refresh: ['quotes'] }, quote(500))
    expect(hasBase(sync)).toBe(false)
  })

  it('skips a tech-captured record', () => {
    const { sync } = openOwner({ role: 'manager', techCaptured: { quotes: ['q1'] } }, quote(0))
    expect(hasBase(sync)).toBe(false)
  })

  it('tech to owner switch: a saved sanitized copy gets no base and cannot overwrite owner-only fields', async () => {
    // The tech device holds q1 with $0 prices and it counts as clean.
    const sanitized = quote(0)
    const server = { id: 'q1', data: quote(500), deleted: false, updated_at: '2026-12-07T00:00:00Z', rev: 3, number: 7 }
    const upserts: unknown[][] = []
    const q = (result: () => { data: unknown, error: null }) => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
      b.single = () => Promise.resolve(result())
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
      return b
    }
    const db = {
      from(table: string) {
        if (table === 'organizations') return { select: () => q(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => q(() => ({ data: null, error: null })) }
        return {
          select: () => q(() => ({ data: table === 'quotes' ? [server] : [], error: null })),
          upsert: (rows: unknown[]) => { if (table === 'quotes') upserts.push(rows); return q(() => ({ data: [], error: null })) },
          update: () => q(() => ({ data: null, error: null })),
        }
      },
      rpc: () => q(() => ({ data: [], error: null })),
    } as unknown as SupabaseClient
    const { sync, state } = openOwner({ role: 'tech' }, sanitized, db)
    // Role switch marks every table for a full refresh, so no base is trusted.
    expect(hasBase(sync)).toBe(false)
    // The owner edits before the pull lands.
    ;(state.quotes[0] as unknown as { note: string }).note = 'owner note'
    await sync.run()
    const sent = upserts.flat() as Array<{ data: ReturnType<typeof quote> }>
    for (const row of sent) expect(row.data.options[0]!.items[0]!.price).not.toBe(0)
    expect((state.quotes[0] as unknown as ReturnType<typeof quote>).options[0]!.items[0]!.price).toBe(500)
  })
})

describe('refused warranty with no office copy', () => {
  it('on a failed fetch is not marked synced and the warranties table is not downloaded again', async () => {
    const w = { id: 'w1', jobId: 'j1', claims: [{ id: 'c1', note: 'late' }] }
    const state = emptyState([])
    ;(state as unknown as { warranties: unknown[] }).warranties = [w]
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: 'x' }, rev: { warranties: { w1: 2 } }, role: 'tech', settings: '',
      synced: { ...emptySynced, warranties: { w1: 'old' } },
    }))
    const notices: string[] = []
    const sync = new Sync({} as SupabaseClient, 'org', false, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
    const inner = sync as unknown as { holdRefusedWarranty: (id: string) => Promise<void>, pullOneWarranty: (id: string) => Promise<unknown>, meta: { synced: { warranties: Record<string, string> }, lastPull: Record<string, string> } }
    vi.spyOn(inner, 'pullOneWarranty').mockResolvedValue('failed')
    await inner.holdRefusedWarranty('w1')
    expect(inner.meta.synced.warranties.w1).toBe('old')
    expect(inner.meta.lastPull.warranties).toBe('x')
    expect(notices).toHaveLength(1)
  })
})

describe('refused warranty the office removed', () => {
  it('drops the local write and base, and tells the user', async () => {
    const w = { id: 'w1', jobId: 'j1', claims: [{ id: 'c1', note: 'late' }] }
    const state = emptyState([])
    ;(state as unknown as { warranties: unknown[] }).warranties = [w]
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: 'x' }, rev: { warranties: { w1: 2 } }, role: 'tech', settings: '',
      synced: { ...emptySynced, warranties: { w1: 'old' } },
    }))
    const notices: string[] = []
    const sync = new Sync({} as SupabaseClient, 'org', false, state, KEY, () => {}, () => {}, () => true, () => {}, (t, s) => notices.push(s ? t : 'NOT STICKY: ' + t))
    const inner = sync as unknown as { holdRefusedWarranty: (id: string) => Promise<void>, pullOneWarranty: (id: string) => Promise<unknown>, bases: Map<string, string>, meta: { synced: { warranties: Record<string, string> } } }
    inner.bases.set('warranties:w1', '{}')
    vi.spyOn(inner, 'pullOneWarranty').mockResolvedValue('gone')
    await inner.holdRefusedWarranty('w1')
    expect((state as unknown as { warranties: unknown[] }).warranties).toHaveLength(0)
    expect(inner.meta.synced.warranties.w1).toBeUndefined()
    expect(inner.bases.has('warranties:w1')).toBe(false)
    expect(notices).toEqual(['A warranty change was not saved because the warranty was removed in the office. Your claim note was saved on this device only: late'])
    expect((inner.meta as unknown as { rev: { warranties: Record<string, number> } }).rev.warranties.w1).toBeUndefined()
    const parked = JSON.parse(store.get(KEY + '.parked') ?? '[]') as Array<{ id: string }>
    expect(parked.map((p) => p.id)).toEqual(['w1'])
  })

  it('is not rebuilt from the completed job by the next backfill', async () => {
    const job = { id: 'j1', status: 'completed', completedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', items: [] }
    const wid = warrantyIdForJob('j1')
    const w = { id: wid, jobId: 'j1', claims: [] }
    const state = emptyState([])
    ;(state as unknown as { warranties: unknown[] }).warranties = [w]
    ;(state as unknown as { jobs: unknown[] }).jobs = [job]
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: 'x' }, rev: { warranties: { [wid]: 2 } }, role: 'tech', settings: '',
      synced: { ...emptySynced, warranties: { [wid]: 'old' } },
    }))
    const sync = new Sync({} as SupabaseClient, 'org', false, state, KEY, () => {}, () => {}, () => true, () => {})
    const inner = sync as unknown as { holdRefusedWarranty: (id: string) => Promise<void>, pullOneWarranty: (id: string) => Promise<unknown> }
    vi.spyOn(inner, 'pullOneWarranty').mockResolvedValue('gone')
    await inner.holdRefusedWarranty(wid)
    const skip = sync.refusedWarrantyIds()
    expect(skip.has(wid)).toBe(true)
    const plan = planWarrantyBackfill(state.jobs as never, state.warranties as never, () => undefined, [], '2026-12-09T00:00:00Z', skip)
    expect(plan.created).toHaveLength(0)
    expect(plan.records).toHaveLength(0)
  })

  it('stays gone after the job changes: the next backfill and sync neither rebuild nor upload it', async () => {
    const job = { id: 'j1', status: 'completed', completedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', items: [] }
    const wid = warrantyIdForJob('j1')
    const state = emptyState([])
    ;(state as unknown as { warranties: unknown[] }).warranties = [{ id: wid, jobId: 'j1', claims: [] }]
    ;(state as unknown as { jobs: unknown[] }).jobs = [job]
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: 'x' }, rev: { warranties: { [wid]: 2 } }, role: 'tech', settings: '',
      synced: { ...emptySynced, warranties: { [wid]: 'old' } },
    }))
    const rpcs: string[] = []
    const q = (result: () => { data: unknown, error: null }) => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
      b.single = () => Promise.resolve(result())
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
      return b
    }
    const db = {
      from(table: string) {
        if (table === 'organizations') return { select: () => q(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => q(() => ({ data: null, error: null })) }
        return { select: () => q(() => ({ data: [], error: null })), upsert: () => q(() => ({ data: [], error: null })), update: () => q(() => ({ data: null, error: null })) }
      },
      rpc: (name: string) => { rpcs.push(name); return q(() => ({ data: [], error: null })) },
    } as unknown as SupabaseClient
    const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, () => {})
    const inner = sync as unknown as { holdRefusedWarranty: (id: string) => Promise<void>, pullOneWarranty: (id: string) => Promise<unknown> }
    vi.spyOn(inner, 'pullOneWarranty').mockResolvedValue('gone')
    await inner.holdRefusedWarranty(wid)
    // Someone edits the completed job: a plain refusal mark would expire here.
    // (`items: []` builds no record, so the real no-rebuild check with a control
    // is in the "real reconcile" block below. This one checks the mark itself.)
    ;(state.jobs[0] as unknown as { updatedAt: string }).updatedAt = '2026-12-05T00:00:00Z'
    const skip = sync.refusedWarrantyIds()
    expect(skip.has(wid)).toBe(true)
    const plan = planWarrantyBackfill(state.jobs as never, state.warranties as never, () => undefined, [], '2026-12-09T00:00:00Z', skip)
    expect(plan.created).toHaveLength(0)
    expect(plan.records).toHaveLength(0)
    await sync.run()
    expect(state.warranties).toHaveLength(0)
    expect(rpcs.filter((n) => n === 'tech_upsert_warranty')).toHaveLength(0)
    expect(sync.refusedWarrantyIds().has(wid)).toBe(true)
  })

  it('a soft-deleted row pulled over a plain refusal mark becomes a permanent gone mark: no rebuild, no upload', async () => {
    const job = { id: 'j1', status: 'completed', completedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', items: [] }
    const wid = warrantyIdForJob('j1')
    const state = emptyState([])
    ;(state as unknown as { jobs: unknown[] }).jobs = [job]
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: '2026-12-01T00:00:00Z' }, rev: {}, role: 'tech', settings: '',
      synced: { ...emptySynced },
      refusedWarranties: { [wid]: { jobUpdatedAt: job.updatedAt, noticed: true } },
    }))
    const rpcs: string[] = []
    const deletedRow = { id: wid, data: { id: wid, jobId: 'j1', claims: [] }, deleted: true, updated_at: '2026-12-08T00:00:00Z', rev: 4 }
    const q = (result: () => { data: unknown, error: null }) => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'gt', 'in', 'abortSignal']) b[m] = () => b
      b.single = () => Promise.resolve(result())
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
      return b
    }
    const db = {
      from(table: string) {
        if (table === 'organizations') return { select: () => q(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => q(() => ({ data: null, error: null })) }
        return { select: () => q(() => ({ data: table === 'warranties' ? [deletedRow] : [], error: null })), upsert: () => q(() => ({ data: [], error: null })), update: () => q(() => ({ data: null, error: null })) }
      },
      rpc: (name: string) => { rpcs.push(name); return q(() => ({ data: [], error: null })) },
    } as unknown as SupabaseClient
    const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, () => {})
    await sync.run()
    // This job has `items: []`, so no warranty record can be built for it and a
    // "not rebuilt" check alone cannot fail. This test covers the gone mark
    // (set by the pull, kept across a job edit). The "gone warranty through the
    // real reconcile" block below uses real line items and has a control.
    ;(state.jobs[0] as unknown as { updatedAt: string }).updatedAt = '2026-12-05T00:00:00Z'
    const skip = sync.refusedWarrantyIds()
    expect(skip.has(wid)).toBe(true)
    const plan = planWarrantyBackfill(state.jobs as never, state.warranties as never, () => undefined, [], '2026-12-09T00:00:00Z', skip)
    expect(plan.created).toHaveLength(0)
    await sync.run()
    expect(state.warranties).toHaveLength(0)
    expect(rpcs.filter((n) => n === 'tech_upsert_warranty')).toHaveLength(0)
  })
})

describe('gone warranty through the real reconcile and the next sync', () => {
  const NOW = '2026-12-09T00:00:00Z'
  const wid = warrantyIdForJob('j1')
  // Real line items: buildWarrantyRecord returns a record for this job.
  const mkJob = () => ({
    id: 'j1', status: 'completed', completedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
    customer: { name: 'Pat' }, serviceAddress: '1 Main St',
    items: [{ id: 'l1', name: 'Torsion spring', qty: 1, price: 0, warrantyMonths: 12 }],
  })
  const mkState = () => {
    const state = emptyState([])
    ;(state as unknown as { jobs: unknown[] }).jobs = [mkJob()]
    return state as unknown as SyncState & { jobs: Array<{ updatedAt: string }>, quotes: never[], catalog: never[] }
  }
  const mkDb = (rpcs: string[], deletedRow?: unknown) => {
    const q = (result: () => { data: unknown, error: null }) => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'gt', 'in', 'abortSignal']) b[m] = () => b
      b.single = () => Promise.resolve(result())
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
      return b
    }
    return {
      from(table: string) {
        if (table === 'organizations') return { select: () => q(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => q(() => ({ data: null, error: null })) }
        return { select: () => q(() => ({ data: table === 'warranties' && deletedRow ? [deletedRow] : [], error: null })), upsert: () => q(() => ({ data: [], error: null })), update: () => q(() => ({ data: null, error: null })) }
      },
      rpc: (name: string) => { rpcs.push(name); return q(() => ({ data: [], error: null })) },
    } as unknown as SupabaseClient
  }
  const open = (state: SyncState, db: SupabaseClient, log: Record<string, unknown>) => {
    store.set(KEY, JSON.stringify({ first: false, lastPull: { warranties: '2026-12-01T00:00:00Z' }, rev: {}, role: 'tech', settings: '', synced: { ...emptySynced }, ...log }))
    return new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, () => {})
  }
  const reconcile = (state: ReturnType<typeof mkState>, sync: Sync) => reconcileWarrantyState(state as never, NOW, sync.refusedWarrantyIds())

  it('control: with no mark the completed job IS rebuilt', () => {
    const state = mkState()
    const sync = open(state, mkDb([]), {})
    reconcile(state, sync)
    expect(state.warranties.map((w) => w.id)).toEqual([wid])
  })

  it('a gone mark with the job unchanged does not count as refused (no chip); a plain mark does', () => {
    const mark = { jobUpdatedAt: '2026-12-01T00:00:00Z', noticed: true }
    const plain = open(mkState(), mkDb([]), { refusedWarranties: { [wid]: mark } })
    expect(plain.status.refused).toBe(1)
    const gone = open(mkState(), mkDb([]), { refusedWarranties: { [wid]: { ...mark, gone: true } } })
    expect(gone.status.refused).toBe(0)
    expect(gone.refusedWarrantyIds().has(wid)).toBe(true)
  })

  it('a gone mark survives a job edit: reconcile and the next run neither rebuild nor upload', async () => {
    const state = mkState()
    const rpcs: string[] = []
    const sync = open(state, mkDb(rpcs), { refusedWarranties: { [wid]: { jobUpdatedAt: '2026-12-01T00:00:00Z', noticed: true, gone: true } } })
    state.jobs[0]!.updatedAt = '2026-12-05T00:00:00Z'
    reconcile(state, sync)
    expect(state.warranties).toHaveLength(0)
    await sync.run()
    reconcile(state, sync)
    await sync.run()
    expect(state.warranties).toHaveLength(0)
    expect(rpcs.filter((n) => n === 'tech_upsert_warranty')).toHaveLength(0)
  })

  it('downgrade path: offline-built warranty meets a deleted office row, then the job is edited', async () => {
    const state = mkState()
    const rpcs: string[] = []
    const deletedRow = { id: wid, data: { id: wid, jobId: 'j1', claims: [] }, deleted: true, updated_at: '2026-12-08T00:00:00Z', rev: 4 }
    const sync = open(state, mkDb(rpcs, deletedRow), {})
    // The tech completed the job offline: the device built the record itself,
    // with a claim note. It has no base and is not marked synced.
    reconcile(state, sync)
    expect(state.warranties.map((w) => w.id)).toEqual([wid])
    ;(state.warranties[0] as unknown as { claims: unknown[] }).claims = [{ id: 'c1', note: 'late' }]
    await sync.run()
    expect(state.warranties).toHaveLength(0)
    expect(sync.refusedWarrantyIds().has(wid)).toBe(true)
    const parked = JSON.parse(store.get(KEY + '.parked') ?? '[]') as Array<{ id: string }>
    expect(parked.map((p) => p.id)).toEqual([wid])
    // Then the job is edited: a plain mark would expire here.
    state.jobs[0]!.updatedAt = '2026-12-05T00:00:00Z'
    reconcile(state, sync)
    await sync.run()
    expect(state.warranties).toHaveLength(0)
    expect(sync.refusedWarrantyIds().has(wid)).toBe(true)
    expect(rpcs.filter((n) => n === 'tech_upsert_warranty')).toHaveLength(0)
  })
})

describe('storage full', () => {
  it('tells the person with the action first, and asks for a toast that stays up', () => {
    const notes: Array<[string, boolean | undefined]> = []
    const state = emptyState([quote(500)])
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: emptySynced }))
    const sync = new Sync({} as SupabaseClient, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m, sticky) => notes.push([m, sticky]))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = { ...memory, setItem: () => { throw new DOMException('full', 'QuotaExceededError') } }
    Object.defineProperty(globalThis, 'localStorage', { value: failing, configurable: true })
    try {
      sync.changed()
      sync.changed()
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true })
      sync.stop()
    }
    expect(notes).toEqual([['Phone storage is full. Keep the app open until this change uploads, or it could be lost.', true]])
  })

  it('a normal successful save never shows the toast', () => {
    const notes: Array<[string, boolean | undefined]> = []
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: emptySynced }))
    const sync = new Sync({} as SupabaseClient, 'org', true, emptyState([quote(500)]), KEY, () => {}, () => {}, () => true, () => {}, (m, sticky) => notes.push([m, sticky]))
    try {
      sync.changed()
      sync.changed()
    } finally { sync.stop() }
    expect(notes).toEqual([])
  })

  it('a quota error logs its name, message and the localStorage size', () => {
    const state = emptyState([quote(500)])
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: emptySynced }))
    const sync = new Sync({} as SupabaseClient, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, () => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing = { ...memory, setItem: () => { throw new DOMException('full', 'QuotaExceededError') } }
    Object.defineProperty(globalThis, 'localStorage', { value: failing, configurable: true })
    try { sync.changed() } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: memory, configurable: true })
      sync.stop()
    }
    const call = warn.mock.calls.find((c) => c[0] === 'sync log not saved')
    warn.mockRestore()
    expect(call?.[1]).toMatchObject({ name: 'QuotaExceededError', message: 'full', localStorageBytes: expect.any(Number) })
  })

  it('an error that is not a quota error does not say storage is full', () => {
    const notes: Array<[string, boolean | undefined]> = []
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: emptySynced }))
    const sync = new Sync({} as SupabaseClient, 'org', true, emptyState([quote(500)]), KEY, () => {}, () => { throw new TypeError('boom') }, () => true, () => {}, (m, sticky) => notes.push([m, sticky]))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try { sync.changed(); sync.changed() } finally { sync.stop() }
    const call = warn.mock.calls.find((c) => c[0] === 'sync log not saved')
    warn.mockRestore()
    expect(notes).toEqual([["Couldn't save this change on the phone. Keep the app open until it uploads, or it could be lost.", true]])
    expect(call?.[1]).toMatchObject({ name: 'TypeError', message: 'boom', localStorageBytes: expect.any(Number) })
  })
})
