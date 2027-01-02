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

it('drops a tombstoned tech payment resent with no stored invoice base', async () => {
  const p1 = { id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }
  const localInv = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [p1], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const server = { ...localInv, status: 'unpaid', payments: [], updatedAt: '2026-12-28T19:00:00.000Z' }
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
        return query(() => ({ data: [{ id: server.id, number: server.number, deleted: false, updated_at: server.updatedAt, rev: 2, data: server }], error: null }))
      }
      if (name === 'tech_record_invoice_payment') {
        return query(() => ({ data: [{ id: server.id, number: server.number, rev: 2, updated_at: server.updatedAt, data: server }], error: null }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [localInv],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    // The stored base does not contain P1, so a union merge would keep it.
    base: { invoices: { 'inv-1': JSON.stringify({ ...server, payments: [], status: 'unpaid' }) } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(state.invoices[0]?.payments ?? []).toEqual([])
  expect(state.invoices[0]?.payment).toBeUndefined()
  expect(sync.status.pending).toBe(0)
})

it('drops a tombstoned payment resent in flight and keeps a newer local payment dirty', async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  let sawUpload = false
  let uploads = 0
  const p1 = { id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }
  const p2 = { id: 'p2', method: 'check', amount: 5, at: '2026-12-28T18:05:00.000Z', by: 'tech' }
  const localInv = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [p1], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const cleared = { ...localInv, status: 'unpaid', payments: [], updatedAt: '2026-12-28T19:00:00.000Z' }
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
        uploads++
        sawUpload = true
        if (uploads === 1) {
          return {
            abortSignal: () => held.then(() => ({ data: [{ id: cleared.id, number: cleared.number, rev: 2, updated_at: cleared.updatedAt, data: cleared }], error: null })),
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => held.then(() => ({ data: [{ id: cleared.id, number: cleared.number, rev: 2, updated_at: cleared.updatedAt, data: cleared }], error: null })).then(res, rej),
          }
        }
        return query(() => ({ data: null, error: { message: 'hold the follow-up upload' } }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [{ ...localInv, payments: [p1] }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    base: { invoices: { 'inv-1': JSON.stringify({ ...cleared, payments: [], status: 'unpaid' }) } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  const run = sync.run()
  for (let i = 0; i < 50 && !sawUpload; i++) await new Promise((r) => setTimeout(r, 20))
  expect(sawUpload).toBe(true)
  state.invoices[0]!.payments = [p1, p2]
  state.invoices[0]!.updatedAt = p2.at
  release()
  await run
  expect(state.invoices[0]?.payments?.map((p) => p.id)).toEqual(['p2'])
  expect(sync.status.pending).toBeGreaterThan(0)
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

it('clears a leftover tech invoice refusal that was not a payment', async () => {
  const stale = { id: 'inv-stale', number: 1102, jobId: 'j1', total: 40, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const paid = { id: 'inv-pay', number: 1103, jobId: 'j2', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const job = { id: 'j1', notes: 'gate code 12', items: [], updatedAt: '2026-12-28T18:05:00.000Z' }
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: (name: string) => {
      if (name === 'tech_record_invoice_payment') return query(() => ({ data: [{ id: paid.id, number: paid.number, rev: 2, updated_at: paid.updatedAt, data: paid }], error: null }))
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], equipment: [], photos: [], warranties: [],
    jobs: [job],
    invoices: [stale, paid],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-stale': 1, 'inv-pay': 1 }, jobs: { j1: 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-stale': 'old', 'inv-pay': 'old' }, jobs: { j1: 'old' } },
    refusedRows: {
      'invoices:inv-stale': { fp: probe.fpOf(stale), at: '2026-12-28T17:00:00.000Z' },
      'jobs:j1': { fp: probe.fpOf(job), at: '2026-12-28T18:05:00.000Z' },
    },
    base: {
      invoices: {
        'inv-stale': JSON.stringify(stale),
        'inv-pay': JSON.stringify({ ...paid, status: 'unpaid', payments: [], updatedAt: '2026-12-28T17:00:00.000Z' }),
      },
      jobs: { j1: JSON.stringify({ ...job, notes: '' }) },
    },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(1)
  expect(state.invoices.find((inv) => inv.id === 'inv-pay')?.payments).toEqual(paid.payments)
  expect(state.jobs[0]?.notes).toBe('gate code 12')
  const saved = JSON.parse(store.get(KEY) || '{}') as { refusedRows?: Record<string, unknown> }
  expect(saved.refusedRows?.['invoices:inv-stale']).toBeUndefined()
  expect(saved.refusedRows?.['jobs:j1']).toBeTruthy()
  await sync.run()
  expect(state.invoices.find((inv) => inv.id === 'inv-pay')?.payments?.[0]?.id).toBe('p1')
  expect(state.jobs[0]?.notes).toBe('gate code 12')
})

it('clears a 60d9806 leftover invoice refusal that was saved without a server copy', async () => {
  // 60d9806 uploaded a dirty invoice view and kept the 403. A clean invoice
  // has no stored base. Status already matches the payments, so the later
  // pull does not change the refused fingerprint.
  const server = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const local = { ...server, updatedAt: '2026-12-28T17:05:00.000Z' }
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
        return query(() => ({ data: [{ id: server.id, number: server.number, deleted: false, updated_at: server.updatedAt, rev: 1, data: server }], error: null }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [local],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: { invoices: server.updatedAt }, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': probe.fpOf(server) } },
    refusedRows: { 'invoices:inv-1': { fp: probe.fpOf(local), at: '2026-12-28T17:05:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(0)
  await sync.run()
  expect(sync.status.refused).toBe(0)
  expect(state.invoices[0]?.updatedAt).toBe(server.updatedAt)
  expect(state.invoices[0]?.payments ?? []).toEqual([])
})

it('clears a leftover invoice refusal before any pull when the invoice has no payment', async () => {
  const local = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:05:00.000Z' }
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [local],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    refusedRows: { 'invoices:inv-1': { fp: probe.fpOf(local), at: '2026-12-28T17:05:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(0)
  expect(sync.status.refusedItems ?? []).toEqual([])
})

it('lists a stuck job refusal and does not clear it as an invoice leftover', async () => {
  const job = { id: 'j1', notes: 'gate', items: [], updatedAt: '2026-12-28T18:05:00.000Z' }
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [job], equipment: [], photos: [], warranties: [], invoices: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { jobs: { j1: 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, jobs: { j1: 'old' } },
    refusedRows: { 'jobs:j1': { fp: probe.fpOf(job), at: '2026-12-28T18:05:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(1)
  expect(sync.status.refusedItems).toEqual([{ kind: 'jobs', id: 'j1', op: 'update', reason: 'no permission', label: 'jobs change was not saved' }])
  expect(state.jobs[0]?.notes).toBe('gate')
})

it('keeps a queued tech payment when the leftover refusal had no server copy', async () => {
  const server = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const local = { ...server, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], updatedAt: '2026-12-28T18:00:00.000Z' }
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
        return query(() => ({ data: [{ id: server.id, number: server.number, deleted: false, updated_at: server.updatedAt, rev: 1, data: server }], error: null }))
      }
      if (name === 'tech_record_invoice_payment') {
        pushes++
        return query(() => ({ data: [{ id: local.id, number: local.number, rev: 2, updated_at: local.updatedAt, data: local }], error: null }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [local],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': probe.fpOf(server) } },
    refusedRows: { 'invoices:inv-1': { fp: probe.fpOf(local), at: '2026-12-28T18:00:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(state.invoices[0]?.payments?.[0]?.id).toBe('p1')
  expect(pushes).toBe(0)
  expect(sync.status.refused).toBe(1)
})

it('keeps a refused tech payment and does not treat it as a leftover view refusal', async () => {
  let pushes = 0
  const invoice = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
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
        return query(() => ({ data: [{ id: invoice.id, number: invoice.number, deleted: false, updated_at: '2026-12-28T17:00:00.000Z', rev: 1, data: { ...invoice, status: 'unpaid', payments: [], updatedAt: '2026-12-28T17:00:00.000Z' } }], error: null }))
      }
      if (name === 'tech_record_invoice_payment') {
        pushes++
        return query(() => ({ data: null, error: { code: '42501', message: 'Techs can only record a payment on this invoice.' } }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [invoice],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    refusedRows: { 'invoices:inv-1': { fp: probe.fpOf(invoice), at: '2026-12-28T18:00:00.000Z' } },
    base: { invoices: { 'inv-1': JSON.stringify({ ...invoice, status: 'unpaid', payments: [], updatedAt: '2026-12-28T17:00:00.000Z' }) } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(1)
  expect(state.invoices[0]?.payments?.[0]?.id).toBe('p1')
  await sync.run()
  expect(pushes).toBe(0)
  expect(sync.status.refused).toBe(1)
  expect(state.invoices[0]?.payments?.[0]?.id).toBe('p1')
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

function refusedPaymentDb(invoice: { id: string, number: number, updatedAt: string }, check: () => { data: unknown, error: unknown }) {
  return {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => query(() => ({ data: rows.map((r) => ({ id: r.id })), error: null })),
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc(name: string, args?: { p_since?: string | null }) {
      // Incremental pull: the deleted invoice is older than the cursor, so it
      // is not in this page. The follow-up check asks with p_since null.
      if (name === 'tech_invoice_rows' && args?.p_since) return query(() => ({ data: [], error: null }))
      if (name === 'tech_invoice_rows') return query(check)
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
}

function refusedPaymentState(invoice: Record<string, unknown>, job?: Record<string, unknown>) {
  return {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: job ? [job] : [], equipment: [], photos: [], warranties: [],
    invoices: [invoice],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
}

it('uploads a queued tech payment while a different invoice refusal is cleared', async () => {
  const staleServer = { id: 'inv-stale', number: 1102, jobId: 'j1', total: 80, status: 'unpaid', payments: [], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const queuedServer = { id: 'inv-queued', number: 1103, jobId: 'j2', total: 90, status: 'unpaid', payments: [], items: [], customer: { name: 'Lee' }, updatedAt: '2026-12-28T17:00:00.000Z' }
  const stale = { ...staleServer, updatedAt: '2026-12-28T17:05:00.000Z' }
  const queued = { ...queuedServer, status: 'partial', payments: [{ id: 'pay-queued', method: 'cash', amount: 15, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], updatedAt: '2026-12-28T18:00:00.000Z' }
  const uploaded: string[] = []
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
        return query(() => ({ data: [
          { id: staleServer.id, number: staleServer.number, deleted: false, updated_at: staleServer.updatedAt, rev: 1, data: staleServer },
          { id: queuedServer.id, number: queuedServer.number, deleted: false, updated_at: queuedServer.updatedAt, rev: 1, data: queuedServer },
        ], error: null }))
      }
      if (name === 'tech_record_invoice_payment') {
        uploaded.push('inv-queued')
        return query(() => ({ data: [{ id: queued.id, number: queued.number, rev: 2, updated_at: queued.updatedAt, data: queued }], error: null }))
      }
      return query(() => ({ data: [], error: null }))
    },
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs: [], equipment: [], photos: [], warranties: [],
    invoices: [stale, queued],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1 },
  } as unknown as SyncState
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: {}, rev: { invoices: { 'inv-stale': 1, 'inv-queued': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-stale': probe.fpOf(staleServer), 'inv-queued': probe.fpOf(queuedServer) } },
    refusedRows: { 'invoices:inv-stale': { fp: probe.fpOf(stale), at: '2026-12-28T17:05:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(uploaded).toEqual(['inv-queued'])
  expect(state.invoices.find((inv) => inv.id === 'inv-queued')?.payments?.[0]?.id).toBe('pay-queued')
  expect(sync.status.refused).toBe(0)
})

it('clears a tech payment refusal after the server says the invoice was deleted', async () => {
  const invoice = { id: 'inv-gone', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const job = { id: 'j1', notes: 'gate code 12', items: [], updatedAt: '2026-12-28T18:05:00.000Z' }
  const db = refusedPaymentDb(invoice, () => ({ data: [{ id: invoice.id, number: invoice.number, deleted: true, updated_at: '2026-12-29T12:00:00.000Z', rev: 2, data: invoice }], error: null }))
  const state = refusedPaymentState(invoice, job)
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: { invoices: '2026-12-30T00:00:00.000Z' }, rev: { invoices: { 'inv-gone': 1 }, jobs: { j1: 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-gone': 'old' }, jobs: { j1: probe.fpOf(job) } },
    refusedRows: { 'invoices:inv-gone': { fp: probe.fpOf(invoice), at: '2026-12-28T18:00:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  expect(sync.status.refused).toBe(1)
  await sync.run()
  expect(sync.status.refused).toBe(0)
  expect(state.invoices.find((inv) => inv.id === 'inv-gone')).toBeUndefined()
  expect(state.jobs[0]?.notes).toBe('gate code 12')
})

it('clears a tech payment refusal when the server no longer returns that invoice', async () => {
  const invoice = { id: 'inv-gone', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'check', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const db = refusedPaymentDb(invoice, () => ({ data: [], error: null }))
  const state = refusedPaymentState(invoice)
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: { invoices: '2026-12-30T00:00:00.000Z' }, rev: { invoices: { 'inv-gone': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-gone': 'old' } },
    refusedRows: { 'invoices:inv-gone': { fp: probe.fpOf(invoice), at: '2026-12-28T18:00:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(sync.status.refused).toBe(0)
  expect(state.invoices).toEqual([])
})

it('keeps a refused tech payment when the server check fails', async () => {
  const invoice = { id: 'inv-1', number: 1102, jobId: 'j1', total: 40, status: 'partial', payments: [{ id: 'p1', method: 'cash', amount: 10, at: '2026-12-28T18:00:00.000Z', by: 'tech' }], items: [], customer: { name: 'Pat' }, updatedAt: '2026-12-28T18:00:00.000Z' }
  const db = refusedPaymentDb(invoice, () => ({ data: null, error: { message: 'fetch failed' } }))
  const state = refusedPaymentState(invoice)
  const probe = new Sync(db, 'org', false, state, 'probe', () => {}) as unknown as { fpOf: (x: unknown) => string }
  store.set(KEY, JSON.stringify({
    first: false, lastPull: { invoices: '2026-12-30T00:00:00.000Z' }, rev: { invoices: { 'inv-1': 1 } }, role: 'tech', settings: '',
    synced: { ...emptySynced, invoices: { 'inv-1': 'old' } },
    refusedRows: { 'invoices:inv-1': { fp: probe.fpOf(invoice), at: '2026-12-28T18:00:00.000Z' } },
  }))
  const sync = new Sync(db, 'org', false, state, KEY, () => {}, () => {}, () => true)
  await sync.run()
  expect(sync.status.refused).toBe(1)
  expect(state.invoices[0]?.payments?.[0]?.id).toBe('p1')
})
