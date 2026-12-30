import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// A real sync run. A tech's warranty edit is refused by the server (42501),
// and the office copy comes back through pullOneWarranty. Counts the runs it
// takes and checks nothing is marked synced before the office copy lands.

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

function query(result: () => { data: unknown, error: unknown }) {
  const b: Record<string, unknown> = {}
  for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

describe('refused warranty edit, full run', () => {
  it('restores the office copy and only then marks it synced', async () => {
    const office = { id: 'w1', jobId: 'j1', claims: [{ id: 'c0', note: 'office claim' }] }
    const local = { id: 'w1', jobId: 'j1', claims: [{ id: 'c0', note: 'office claim' }, { id: 'c1', note: 'tech claim', visitJobId: 'j9', resolution: 'approved', resolvedAt: '2026-12-08' }] }
    const pushes: string[] = []
    const rowPulls: string[] = []
    const fullPulls: number[] = []
    const db = {
      from(table: string) {
        if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
        return {
          select: () => {
            const q = query(() => ({ data: table === 'warranties' ? [{ id: 'w1', data: office, deleted: false, rev: 3, updated_at: '2026-12-07T00:00:00Z' }] : [], error: null }))
            let single = false
            let incremental = false
            const gte = q.gte as (...a: unknown[]) => unknown
            q.gte = (...a: unknown[]) => { incremental = true; return gte(...a) }
            const orig = q.eq as (...a: unknown[]) => unknown
            q.eq = (col: unknown, val: unknown) => { if (table === 'warranties' && col === 'id') { single = true; rowPulls.push(String(val)) } return orig(col, val) }
            const t = q.then as (r: (v: unknown) => unknown, j?: (e: unknown) => unknown) => unknown
            q.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => { if (table === 'warranties' && !single && !incremental) fullPulls.push(1); return t(res, rej) }
            return q
          },
          upsert: () => query(() => ({ data: [], error: null })),
          update: () => query(() => ({ data: null, error: null })),
        }
      },
      rpc(name: string) {
        if (name === 'tech_upsert_warranty') { pushes.push(name); return query(() => ({ data: null, error: { code: '42501', message: 'refused' } })) }
        return query(() => ({ data: [], error: null }))
      },
    } as unknown as SupabaseClient

    const state = {
      quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [], warranties: [local],
      settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    store.set(KEY, JSON.stringify({
      first: false, lastPull: { warranties: '2026-12-06T00:00:00.000Z' }, rev: { warranties: { w1: 2 } }, role: 'tech', settings: '',
      base: { warranties: { w1: JSON.stringify(office) } },
      synced: { ...emptySynced, warranties: { w1: 'old-fingerprint' } },
    }))
    const notices: string[] = []
    const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
    const meta = () => (sync as unknown as { meta: { synced: { warranties: Record<string, string> } } }).meta
    const fpOf = (x: unknown) => (sync as unknown as { fpOf: (v: unknown) => string }).fpOf(x)

    await sync.run()
    // The server refused once, the office row was pulled for that one id,
    // and the refused claim (with its outcome) was not left as synced.
    expect(pushes).toHaveLength(1)
    expect(rowPulls).toEqual(['w1'])
    expect(notices).toHaveLength(1)
    const w = state.warranties[0] as unknown as { claims: Array<{ id: string, note?: string, visitJobId?: string, resolution?: string, resolvedAt?: string }> }
    expect(w.claims.map((c) => c.id)).toEqual(['c0', 'c1'])
    expect(w.claims.find((c) => c.id === 'c1')).toEqual({ id: 'c1', note: 'tech claim' })
    // The retained tech claim still has to upload, so the record is not synced.
    expect(meta().synced.warranties.w1).not.toBe(fpOf(state.warranties[0]))
    expect(meta().synced.warranties.w1).toBe('old-fingerprint')
    // No full table download, and lastPull is untouched.
    expect(fullPulls).toHaveLength(0)
    // Run 2 uploads the retained claim. The server refuses it again, which
    // restores the office copy again; still nothing is marked synced, so the
    // chain is one refusal and one row pull per run, never a table download.
    await sync.run()
    expect(pushes).toHaveLength(2)
    expect(rowPulls).toEqual(['w1', 'w1'])
    expect(meta().synced.warranties.w1).toBe('old-fingerprint')
    expect(fullPulls).toHaveLength(0)
  })
})
