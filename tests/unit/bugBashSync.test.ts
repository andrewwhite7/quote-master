import { afterAll, beforeEach, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// A 23514 from the new customer/warranty guards must be held and shown,
// not retried on every sync (#216).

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

it('holds a customer the identity guard rejects and does not retry it unchanged', async () => {
  const attempts: string[][] = []
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => {
          if (table === 'customers') attempts.push(rows.map((r) => r.id))
          if (rows.some((r) => r.id === 'blank')) return query(() => ({ data: null, error: { code: '23514', message: 'Add a name, phone, or email.' } }))
          return query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, catalog: [], templates: [], equipment: [], photos: [], warranties: [], invoices: [], jobs: [],
    customers: [{ id: 'blank', name: '', phone: '', email: '', address: '', notes: '', createdAt: '' }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const notices: string[] = []
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
  await sync.run()
  expect(sync.status.refused).toBe(1)
  expect(notices.some((n) => /couldn't be saved/.test(n))).toBe(true)
  const before = attempts.length
  await sync.run()
  expect(attempts.length).toBe(before)
})

it('holds a tech warranty the guard rejects instead of retrying the upsert', async () => {
  let pushes = 0
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: () => query(() => ({ data: [], error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string) {
      if (name === 'tech_upsert_warranty') {
        pushes++
        return query(() => ({ data: null, error: { code: '23514', message: 'Every part needs a name.' } }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], invoices: [], equipment: [], photos: [],
    warranties: [{ id: 'w_j1', startDate: '2026-12-04', components: [], claims: [] }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'tech', synced: emptySynced, settings: '' }))
  const notices: string[] = []
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
  await sync.run()
  expect(pushes).toBe(1)
  expect(sync.status.refused).toBe(1)
  expect(notices.some((n) => /couldn't be saved/.test(n))).toBe(true)
  await sync.run()
  expect(pushes).toBe(1)
})

it('holds an invoice the tech payment guard rejects and does not retry it unchanged', async () => {
  let pushes = 0
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string) {
      if (name === 'tech_record_invoice_payment') {
        pushes++
        return query(() => ({ data: null, error: { code: '42501', message: 'Techs can only record a payment on this invoice.' } }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [{ id: 'inv-1', number: 1102, jobId: 'j1', total: 1, status: 'paid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'tech', synced: emptySynced, settings: '' }))
  const notices: string[] = []
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
  await sync.run()
  expect(pushes).toBe(0)
  expect(sync.status.refused).toBe(0)
  expect(notices.some((n) => /couldn't be saved|no permission/.test(n))).toBe(false)
})

it('keeps a tech payment recorded while an earlier invoice upload is in flight', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let sawUpload = false
  const paid = { id: 'inv-a', number: 1101, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p-a', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const noise = { id: 'inv-b', number: 1102, jobId: 'j2', total: 40, status: 'paid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const late = { id: 'p-b', method: 'cash', amount: 5, at: '2026-12-28T18:05:00.000Z', by: 'tech' }
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string, args?: { p_id?: string, p_data?: { payments?: Array<{ id: string }> } }) {
      if (name === 'tech_record_invoice_payment') {
        sawUpload = true
        const invoice = args?.p_id === 'inv-b'
          ? { ...noise, status: 'partial', payments: [late], updatedAt: late.at }
          : paid
        return {
          abortSignal: () => held.then(() => ({ data: [{ id: invoice.id, number: invoice.number, rev: 2, updated_at: invoice.updatedAt, data: invoice }], error: null })),
          then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => held.then(() => ({ data: [{ id: invoice.id, number: invoice.number, rev: 2, updated_at: invoice.updatedAt, data: invoice }], error: null })).then(res, rej),
        }
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [paid, noise],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-a': 1, 'inv-b': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-a': 'old', 'inv-b': 'old' } },
    base: { invoices: {
      'inv-a': JSON.stringify({ ...paid, status: 'unpaid', payments: [], updatedAt: '2026-12-28T17:00:00.000Z' }),
      'inv-b': JSON.stringify({ ...noise, status: 'unpaid', updatedAt: '2026-12-28T16:00:00.000Z' }),
    } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  const run = sync.run()
  for (let i = 0; i < 50 && !sawUpload; i++) await new Promise((r) => setTimeout(r, 20))
  expect(sawUpload).toBe(true)
  state.invoices[1]!.payments = [late]
  state.invoices[1]!.status = 'partial'
  state.invoices[1]!.updatedAt = late.at
  release()
  await run
  expect(state.invoices.find((inv) => inv.id === 'inv-b')?.payments?.[0]?.id).toBe('p-b')
})

it('does not count a dropped non-payment tech invoice as a missing upload', async () => {
  let pulls = 0
  const noise = { id: 'inv-b', number: 1102, jobId: 'j2', total: 40, status: 'paid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string) {
      if (name === 'tech_invoice_rows') pulls++
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [noise],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-b': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-b': 'old' } },
    base: { invoices: { 'inv-b': JSON.stringify({ ...noise, status: 'unpaid', updatedAt: '2026-12-28T16:00:00.000Z' }) } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(pulls).toBe(1)
  expect(sync.status.pending).toBe(0)
  expect(state.invoices[0]?.status).toBe('unpaid')
  const probe = sync as unknown as { missingUploads: Map<string, number> }
  expect(probe.missingUploads.get('invoices:inv-b') ?? 0).toBe(0)
})

it('uploads a tech invoice only after a new payment, and holds a refused payment', async () => {
  let pushes = 0
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string) {
      if (name === 'tech_invoice_rows') {
        return query(() => ({ data: [{ id: 'inv-1', number: 1102, deleted: false, updated_at: '2026-12-28T17:00:00.000Z', rev: 1, data: { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' } }], error: null }))
      }
      if (name === 'tech_record_invoice_payment') {
        pushes++
        return query(() => ({ data: null, error: { code: '42501', message: 'Techs can only record a payment on this invoice.' } }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const invoice = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [invoice],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    base: { invoices: { 'inv-1': JSON.stringify({ ...invoice, status: 'unpaid', payments: [], updatedAt: '2026-12-28T17:00:00.000Z' }) } },
  }))
  const notices: string[] = []
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true, (t) => notices.push(t))
  await sync.run()
  expect(pushes).toBeGreaterThan(0)
  expect(sync.status.refused).toBe(1)
  expect(notices.some((n) => /couldn't be saved/.test(n))).toBe(true)
})
