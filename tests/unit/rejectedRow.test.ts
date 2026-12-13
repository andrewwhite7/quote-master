import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// #216: one permanently rejected row must not block later rows or tables.
// Real Sync run against a fake PostgREST that rejects one customer row.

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

function setup() {
  const uploaded: Record<string, string[]> = {}
  const attempts: string[][] = []
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => {
          if (table === 'customers') attempts.push(rows.map((r) => r.id))
          if (rows.some((r) => r.id === 'bad')) return query(() => ({ data: null, error: { code: '23514', message: 'check violation' } }))
          ;(uploaded[table] ??= []).push(...rows.map((r) => r.id))
          return query(() => ({ data: rows.map((r) => ({ id: r.id, rev: 1 })), error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, catalog: [], templates: [], equipment: [], photos: [], warranties: [], invoices: [],
    customers: [{ id: 'good1', name: 'A' }, { id: 'bad', name: 'B' }, { id: 'good2', name: 'C' }],
    jobs: [{ id: 'j1', status: 'scheduled', items: [], customer: { name: 'A' } }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const notices: string[] = []
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
  return { sync, state, uploaded, attempts, notices }
}

describe('a permanently rejected row (#216)', () => {
  it('is held and surfaced while the other rows and later tables still upload', async () => {
    const { sync, state, uploaded, notices } = setup()
    await sync.run()
    expect(uploaded.customers).toEqual(['good1', 'good2'])
    expect(uploaded.jobs).toEqual(['j1'])
    expect(sync.status.state).not.toBe('error')
    expect(sync.status.refused).toBe(1)
    expect(sync.status.pending).toBe(0)
    expect(sync.hasRefusedJobs()).toBe(true)
    expect(notices).toHaveLength(1)
    // Recoverable: the rejected row is still on the device, unchanged.
    expect(state.customers.map((c) => c.id)).toContain('bad')
  })

  it('is not retried while unchanged, and is retried once edited', async () => {
    const { sync, state, attempts } = setup()
    await sync.run()
    const before = attempts.length
    await sync.run()
    expect(attempts.length).toBe(before)
    ;(state.customers.find((c) => c.id === 'bad') as { name: string }).name = 'B2'
    await sync.run()
    expect(attempts.length).toBeGreaterThan(before)
  })

  it('stays out of the pending count after Dismiss, and the chip clears', async () => {
    const { sync } = setup()
    await sync.run()
    sync.dismissRefusedJobs()
    expect(sync.status.refused).toBe(0)
    expect(sync.status.pending).toBe(0)
  })
})
