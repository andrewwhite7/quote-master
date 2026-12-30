import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// A restart that loses the saved revision must still merge. If the merge base
// is gone too, the other device's edit has to survive: this device cannot
// prove which fields it changed, so it must not upload over theirs.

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

const baseQuote = () => ({
  id: 'q1',
  number: 7,
  note: '',
  customer: { name: 'Pat', phone: '' },
  options: [{ id: 'o1', items: [{ id: 'l1', name: 'Spring', qty: 1, price: 100 }] }],
})

function fingerprint(x: unknown) {
  const probe = new Sync({} as SupabaseClient, 'org', false, emptyState([]), 'probe', () => {})
  return (probe as unknown as { fpOf: (v: unknown) => string }).fpOf(x)
}

function emptyState(quotes: unknown[]): SyncState {
  return {
    quotes, activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [], warranties: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

function query(result: () => { data: unknown, error: null }) {
  const b: Record<string, unknown> = {}
  const self = () => b
  for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = self
  b.single = () => Promise.resolve(result())
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
  return b
}

function mockDb(server: unknown, upserts: unknown[]) {
  return {
    from(table: string) {
      if (table === 'organizations') {
        return {
          select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })),
          update: () => query(() => ({ data: null, error: null })),
        }
      }
      return {
        select: () => query(() => ({ data: table === 'quotes' ? [server] : [], error: null })),
        upsert: (rows: unknown[]) => {
          if (table === 'quotes') upserts.push(...rows)
          const sent = (rows as Array<{ id: string, data: unknown }>)[0]
          return query(() => ({ data: sent ? [{ id: sent.id, rev: 5, number: 7, data: sent.data }] : [], error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
}

describe('missing revision merge (#70)', () => {
  it('merges a dirty local quote when the saved rev is gone, and uploads against the server rev', async () => {
    const base = baseQuote()
    const local = { ...baseQuote(), customer: { name: 'Pat', phone: '972-555-0111' } }
    const serverData = { ...baseQuote(), note: 'Saved on the other device' }
    store.set(KEY, JSON.stringify({
      first: false,
      lastPull: { quotes: '2026-12-01T00:00:00.000Z' },
      rev: { quotes: {} },
      base: { quotes: { q1: JSON.stringify(base) } },
      settings: '',
      synced: { ...emptySynced, quotes: { q1: fingerprint(base) } },
    }))
    const upserts: unknown[] = []
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T00:00:00.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {})
    try {
      await sync.run()
      const quote = state.quotes[0] as unknown as ReturnType<typeof baseQuote>
      expect(quote.customer.phone).toBe('972-555-0111')
      expect(quote.note).toBe('Saved on the other device')
      expect(upserts.length).toBeGreaterThan(0)
      const sent = upserts[0] as { rev: number, data: ReturnType<typeof baseQuote> }
      expect(sent.rev).toBe(4)
      expect(sent.data.note).toBe('Saved on the other device')
      expect(sent.data.customer.phone).toBe('972-555-0111')
    } finally {
      sync.stop()
    }
  })

  it('keeps the other device edit when both the rev and the merge base are gone', async () => {
    const base = baseQuote()
    const local = { ...baseQuote(), customer: { name: 'Pat', phone: '972-555-0111' } }
    const serverData = { ...baseQuote(), note: 'Saved on the other device' }
    store.set(KEY, JSON.stringify({
      first: false,
      lastPull: { quotes: '2026-12-01T00:00:00.000Z' },
      rev: { quotes: {} },
      settings: '',
      synced: { ...emptySynced, quotes: { q1: fingerprint(base) } },
    }))
    const upserts: unknown[] = []
    const notices: string[] = []
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T00:00:00.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notices.push(m))
    try {
      await sync.run()
      const quote = state.quotes[0] as unknown as ReturnType<typeof baseQuote>
      expect(quote.note).toBe('Saved on the other device')
      for (const row of upserts as Array<{ data: ReturnType<typeof baseQuote> }>) {
        expect(row.data.note).toBe('Saved on the other device')
      }
      const parked = JSON.parse(store.get(KEY + '.parked') || '[]') as Array<{ data: { customer?: { phone?: string } } }>
      expect(parked.some((p) => p.data.customer?.phone === '972-555-0111')).toBe(true)
      expect(notices.some((n) => /could not be combined/i.test(n))).toBe(true)
    } finally {
      sync.stop()
    }
  })
})
