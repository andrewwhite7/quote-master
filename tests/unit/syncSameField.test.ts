import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// Reconnect after an offline edit must not upload over a newer save of the
// same field. The winner is the later edit, not the later upload.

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
  note: 'base note',
  title: 'Base title',
  updatedAt: '2026-12-30T12:00:00.000Z',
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
  b.maybeSingle = () => Promise.resolve(result())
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
          return query(() => ({ data: sent ? [{ id: sent.id, rev: 5, number: 7, data: sent.data, updated_at: '2026-12-30T12:01:00.000Z' }] : [], error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
}

function metaFor(local: ReturnType<typeof baseQuote>, stamps: Record<string, { at: string, value: string }>) {
  const base = baseQuote()
  return {
    first: false,
    lastPull: { quotes: '2026-12-01T00:00:00.000Z' },
    rev: { quotes: { q1: 3 } },
    base: { quotes: { q1: JSON.stringify(base) } },
    baseClock: { quotes: { q1: { serverAt: '2026-12-30T12:00:00.000Z', seenAt: '2026-12-30T12:00:00.000Z' } } },
    fieldEdits: { quotes: { q1: stamps } },
    settings: '',
    synced: { ...emptySynced, quotes: { q1: fingerprint(base) } },
  }
}

describe('same-field reconnect (#70 A6)', () => {
  it('keeps the newer server note and toasts when the offline edit is older', async () => {
    const local = { ...baseQuote(), note: 'A6 note S1 offline older', updatedAt: '2026-12-30T12:00:10.000Z' }
    store.set(KEY, JSON.stringify(metaFor(local, {
      note: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(local.note) },
    })))
    const upserts: unknown[] = []
    const notices: string[] = []
    const serverData = { ...baseQuote(), note: 'A6 note S2 online newer', updatedAt: '2026-12-30T12:00:26.000Z' }
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T12:00:26.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notices.push(m))
    try {
      await sync.run()
      const quote = state.quotes[0] as unknown as ReturnType<typeof baseQuote>
      expect(quote.note).toBe('A6 note S2 online newer')
      for (const row of upserts as Array<{ data: { note: string } }>) {
        expect(row.data.note).toBe('A6 note S2 online newer')
      }
      expect(notices).toContain('Your offline change to Note was replaced by a newer edit from another device.')
    } finally {
      sync.stop()
    }
  })

  it('uploads the local note when that edit is newer than the server save', async () => {
    const local = { ...baseQuote(), note: 'offline newer', updatedAt: '2026-12-30T12:00:40.000Z' }
    store.set(KEY, JSON.stringify(metaFor(local, {
      note: { at: '2026-12-30T12:00:40.000Z', value: JSON.stringify(local.note) },
    })))
    const upserts: unknown[] = []
    const notices: string[] = []
    const serverData = { ...baseQuote(), note: 'server older', updatedAt: '2026-12-30T12:00:20.000Z' }
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T12:00:20.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, (m) => notices.push(m))
    try {
      await sync.run()
      const quote = state.quotes[0] as unknown as ReturnType<typeof baseQuote>
      expect(quote.note).toBe('offline newer')
      expect(upserts.length).toBeGreaterThan(0)
      expect((upserts[0] as { data: { note: string }, rev: number }).data.note).toBe('offline newer')
      expect((upserts[0] as { rev: number }).rev).toBe(4)
      expect(notices.some((n) => /replaced by a newer edit/.test(n))).toBe(false)
    } finally {
      sync.stop()
    }
  })

  it('parks the replaced offline note so it can be recovered', async () => {
    const local = { ...baseQuote(), note: 'A6 note S1 offline older', updatedAt: '2026-12-30T12:00:10.000Z' }
    store.set(KEY, JSON.stringify(metaFor(local, {
      note: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(local.note) },
    })))
    const upserts: unknown[] = []
    const serverData = { ...baseQuote(), note: 'A6 note S2 online newer', updatedAt: '2026-12-30T12:00:26.000Z' }
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T12:00:26.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {}, () => true, () => {}, () => {})
    try {
      await sync.run()
      const parked = JSON.parse(store.get(`${KEY}.parked`) || '[]') as Array<{ reason?: string, values?: { note?: string }, dropped?: string[] }>
      expect(parked.some((row) => row.reason === 'same-field-replaced' && row.values?.note === 'A6 note S1 offline older' && row.dropped?.includes('note'))).toBe(true)
      expect(sync.restoreReplacedEdit('quotes', 'q1')).toBe(true)
      expect((state.quotes[0] as unknown as ReturnType<typeof baseQuote>).note).toBe('A6 note S1 offline older')
    } finally {
      sync.stop()
    }
  })

  it('records the server clock after a successful upload of a new local quote', async () => {
    const local = { ...baseQuote(), id: 'q-new', note: 'created here', updatedAt: '2026-12-30T12:00:00.000Z' }
    store.set(KEY, JSON.stringify({
      first: false,
      lastPull: { quotes: '2026-12-01T00:00:00.000Z' },
      rev: { quotes: {} },
      base: { quotes: {} },
      settings: '',
      synced: { ...emptySynced },
    }))
    const upserts: unknown[] = []
    const server = { id: 'q-new', data: local, deleted: false, updated_at: '2026-12-30T12:01:00.000Z', rev: 1, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {})
    try {
      await sync.run()
      const meta = JSON.parse(store.get(KEY) || '{}') as { baseClock?: { quotes?: Record<string, { serverAt: string }> } }
      expect(meta.baseClock?.quotes?.['q-new']?.serverAt).toBe('2026-12-30T12:01:00.000Z')
    } finally {
      sync.stop()
    }
  })

  it('keeps both edits when the two devices changed different fields', async () => {
    const local = { ...baseQuote(), note: 'note from S1', updatedAt: '2026-12-30T12:00:10.000Z' }
    store.set(KEY, JSON.stringify(metaFor(local, {
      note: { at: '2026-12-30T12:00:10.000Z', value: JSON.stringify(local.note) },
    })))
    const upserts: unknown[] = []
    const serverData = { ...baseQuote(), title: 'title from S2', updatedAt: '2026-12-30T12:00:26.000Z' }
    const server = { id: 'q1', data: serverData, deleted: false, updated_at: '2026-12-30T12:00:26.000Z', rev: 4, number: 7 }
    const state = emptyState([local])
    const sync = new Sync(mockDb(server, upserts), 'org', true, state, KEY, () => {}, () => {})
    try {
      await sync.run()
      const quote = state.quotes[0] as unknown as ReturnType<typeof baseQuote>
      expect(quote.note).toBe('note from S1')
      expect(quote.title).toBe('title from S2')
      expect(upserts.length).toBeGreaterThan(0)
      const sent = upserts[0] as { data: { note: string, title: string } }
      expect(sent.data.note).toBe('note from S1')
      expect(sent.data.title).toBe('title from S2')
    } finally {
      sync.stop()
    }
  })
})
