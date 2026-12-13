import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, sanitizeTechState, type SyncState } from '../../app/utils/sync'

// #110: owner -> tech switch with unsynced owner work. Real Sync instances.

const store = new Map<string, string>()
const memory = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)) },
  removeItem: (k: string) => { store.delete(k) }, clear: () => store.clear(), key: () => null, length: 0,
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
function query(result: () => { data: unknown, error: unknown }) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}
const probe = () => new Sync({} as SupabaseClient, 'org', false, { quotes: [], jobs: [], invoices: [], catalog: [], templates: [], customers: [], equipment: [], photos: [], warranties: [], activity: {}, settings: {} } as unknown as SyncState, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }

const syncedJob = { id: 'j1', status: 'scheduled', assigneeId: 'tech-1', items: [{ id: 'l1', name: 'Spring', qty: 1, price: 120, cost: 40 }] }
function ownerState() {
  // Clone the lines: sanitizeTechState zeroes prices in place, and a shared
  // object would leak $0 into the next test.
  const job = { ...syncedJob, assigneeId: 'tech-2', items: [...structuredClone(syncedJob.items), { id: 'l2', name: 'New line', qty: 1, price: 75, cost: 20 }] }
  return {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], equipment: [], photos: [], warranties: [],
    invoices: [{ id: 'i1', number: 1, jobId: 'j1', status: 'sent', payments: [{ id: 'p1', amount: 50 }] }],
    jobs: [job],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 2 },
  } as unknown as SyncState
}

function db(calls: Record<string, unknown[]>) {
  return {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 2 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: unknown[]) => { (calls[table] ??= []).push(...rows); return query(() => ({ data: [], error: null })) },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: (name: string, args: unknown) => { (calls[name] ??= []).push(args); return query(() => ({ data: [], error: null })) },
  } as unknown as SupabaseClient
}

describe('owner -> tech switch keeps unsynced owner work (#110)', () => {
  it('parks the invoice, payment and job edits, uploads no $0 job, then hands them back', async () => {
    const fp = probe().fpOf.bind(probe())
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: { ...emptySynced, jobs: { j1: fp(syncedJob) } } }))
    const state = ownerState()
    const notes: string[] = []
    const owner = new Sync(db({}), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notes.push(m))
    // The live switch: park, sanitize, then a tech Sync starts on the same lists.
    owner.parkOwnerState()
    sanitizeTechState(state)
    expect(state.invoices).toHaveLength(0)
    expect(notes.join(' ')).toMatch(/2 unsynced office changes kept/)
    const hold = JSON.parse(store.get(KEY + '.ownerHold')!)
    expect(hold.invoices[0].payments).toEqual([{ id: 'p1', amount: 50 }])
    expect(hold.jobs[0].items).toHaveLength(2)
    expect(hold.jobs[0].assigneeId).toBe('tech-2')

    const calls: Record<string, unknown[]> = {}
    const tech = new Sync(db(calls), 'org', false, state, KEY, () => {}, () => {}, () => true)
    await tech.run()
    expect(calls.tech_upsert_job ?? []).toHaveLength(0)
    expect(calls.invoices ?? []).toHaveLength(0)

    // Back to owner: the records return and upload as they were.
    const back: Record<string, unknown[]> = {}
    const owner2 = new Sync(db(back), 'org', true, state, KEY, () => {}, () => {}, () => true)
    expect(state.invoices.map((i) => i.id)).toEqual(['i1'])
    expect(state.jobs[0]!.items.map((i) => i.price)).toEqual([120, 75])
    expect(state.jobs[0]!.assigneeId).toBe('tech-2')
    void owner2
  })

  it('keeps invoices and job prices when storage is full, and stays safe on the next start', () => {
    const fp = probe().fpOf.bind(probe())
    store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'manager', settings: '', synced: { ...emptySynced, jobs: { j1: fp(syncedJob) } } }))
    const state = ownerState()
    const notes: string[] = []
    const owner = new Sync(db({}), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notes.push(m))
    const realSet = memory.setItem
    memory.setItem = (k: string, v: string) => { if (k === KEY + '.ownerHold') throw new Error('QuotaExceededError'); realSet(k, v) }
    try {
      // The live switch: a failed park must tell the caller not to sanitize.
      expect(owner.parkOwnerState()).toBe(false)
      expect(notes.join(' ')).toMatch(/Couldn't keep/)
      expect(JSON.parse(store.get(KEY)!).role).toBe('manager')
      // Next start as a tech with storage still full: still nothing sanitized.
      new Sync(db({}), 'org', false, state, KEY, () => {}, () => {}, () => true)
      expect(state.invoices.map((i) => i.id)).toEqual(['i1'])
      expect(state.jobs[0]!.items.map((i) => i.price)).toEqual([120, 75])
      expect(JSON.parse(store.get(KEY)!).role).toBe('manager')
    } finally {
      memory.setItem = realSet
    }
  })
})
