import { afterAll, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// #106: unsynced tech edits (prices stripped) must not go up the owner path
// after the same account becomes an owner.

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

function query(result: () => { data: unknown, error: null }) {
  const b: Record<string, unknown> = {}
  const self = () => b
  for (const m of ['select', 'eq', 'order', 'limit', 'gte', 'in', 'abortSignal']) b[m] = () => self()
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

const job = (price: number, assigneeId: string, status: string) => ({
  id: 'j1', status, assigneeId, items: [{ id: 'l1', name: 'Spring', qty: 1, price }],
})
const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {} }

describe('role switch with unsynced tech edits', () => {
  it('never uploads the tech copy as an owner, takes the server copy, and says so', async () => {
    store.clear()
    const metaKey = 'qm.org.sync'
    // The tech copy was synced as a $0 / unassigned job, then completed offline.
    const techSynced = job(0, '', 'scheduled')
    const probe = new Sync({} as SupabaseClient, 'org', false, { quotes: [], jobs: [], invoices: [], catalog: [], templates: [], customers: [], equipment: [], photos: [], activity: {}, settings: {} } as unknown as SyncState, 'probe', () => {})
    const fpOf = (probe as unknown as { fpOf: (x: unknown) => string }).fpOf.bind(probe)
    store.set(metaKey, JSON.stringify({
      first: false, lastPull: {}, rev: { jobs: { j1: 3 } }, role: 'tech',
      synced: { ...emptySynced, jobs: { j1: fpOf(techSynced) } }, settings: '',
    }))
    const state = {
      quotes: [], activity: {}, customers: [], catalog: [], templates: [],
      jobs: [job(0, '', 'completed')], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const server = job(500, 'other-tech', 'scheduled')
    const jobUpserts: unknown[] = []
    const db = {
      from(table: string) {
        if (table === 'organizations') {
          return {
            select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })),
            update: () => query(() => ({ data: null, error: null })),
          }
        }
        return {
          select: () => query(() => ({ data: table === 'jobs' ? [{ id: 'j1', data: server, deleted: false, updated_at: '2026-12-07T00:00:00Z', rev: 5 }] : [], error: null })),
          upsert: (rows: unknown) => { if (table === 'jobs') jobUpserts.push(rows); return query(() => ({ data: [], error: null })) },
          update: () => query(() => ({ data: null, error: null })),
        }
      },
      rpc: () => query(() => ({ data: [], error: null })),
    } as unknown as SupabaseClient
    const notes: string[] = []
    const sync = new Sync(db, 'org', true, state, metaKey, () => {}, () => {}, () => true, (m) => notes.push(m))
    await sync.run()

    expect(jobUpserts).toEqual([])
    expect(state.jobs[0]!.items[0]!.price).toBe(500)
    expect(state.jobs[0]!.assigneeId).toBe('other-tech')
    expect(state.jobs[0]!.status).toBe('scheduled')
    expect(notes.length).toBe(1)
    expect(JSON.parse(store.get(metaKey)!).techCaptured.jobs).toEqual([])
  })
})
