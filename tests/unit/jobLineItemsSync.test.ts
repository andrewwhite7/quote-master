import { afterAll, beforeEach, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'

// A line-item trigger rejection must not leave the outbox uploading forever.
// Completed empty jobs and notes edits still upload.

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

function setup(reject: (table: string, row: { id: string, data?: { status?: string, items?: unknown[], notes?: string } }) => boolean) {
  const uploaded: Record<string, string[]> = {}
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string, data?: { status?: string, items?: unknown[], notes?: string } }>) => {
          if (rows.some((r) => reject(table, r))) {
            return query(() => ({ data: null, error: { code: '23514', message: 'Add at least one line item before invoicing this job' } }))
          }
          ;(uploaded[table] ??= []).push(...rows.map((r) => r.id))
          return query(() => ({ data: rows.map((r) => ({ id: r.id, rev: 1, number: 1100 })), error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, catalog: [], templates: [], equipment: [], photos: [], warranties: [],
    customers: [],
    jobs: [{
      id: 'j-empty', status: 'completed', items: [], notes: 'Gate code',
      customer: { name: 'Pat', phone: '', email: '', address: '' },
    }],
    invoices: [],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1101 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {})
  return { sync, state, uploaded }
}

it('uploads a completed empty job and a notes edit', async () => {
  const { sync, uploaded } = setup(() => false)
  await sync.run()
  expect(uploaded.jobs).toEqual(['j-empty'])
  expect(sync.status.pending).toBe(0)
  expect(sync.status.refused ?? 0).toBe(0)
})

it('retries a customer and empty job when the first upsert returns no row', async () => {
  let customerAttempts = 0
  let jobAttempts = 0
  const uploaded: Record<string, string[]> = {}
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: (rows: Array<{ id: string }>) => {
          if (table === 'customers') customerAttempts++
          if (table === 'jobs') jobAttempts++
          // First reply looks successful but names no row, which used to leave
          // the customer dirty with no retry (customers have no revision).
          if ((table === 'customers' && customerAttempts === 1) || (table === 'jobs' && jobAttempts === 1)) {
            return query(() => ({ data: [], error: null }))
          }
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
    customers: [{ id: 'c-sync', name: 'QA2-561R Sync', phone: '', email: '', address: '', notes: '', createdAt: '2026-12-29T00:00:00.000Z' }],
    jobs: [{
      id: 'j-sync', status: 'scheduled', items: [], notes: '',
      customer: { name: 'QA2-561R Sync', phone: '', email: '', address: '' }, customerId: 'c-sync',
    }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1101 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {})
  try {
    await sync.run()
    const start = Date.now()
    while (sync.status.pending > 0 && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 40))
      if (sync.status.state === 'idle' && !sync.status.retrying) await sync.run()
    }
    expect(uploaded.customers).toEqual(['c-sync'])
    expect(uploaded.jobs).toEqual(['j-sync'])
    expect(sync.status.pending).toBe(0)
  } finally {
    sync.stop()
  }
})

it('stops tight-looping a row whose upsert keeps returning no saved copy', async () => {
  let posts = 0
  const db = {
    from(table: string) {
      if (table === 'organizations') return { select: () => query(() => ({ data: { settings: {}, next_quote_number: 10, next_invoice_number: 1 }, error: null })), update: () => query(() => ({ data: null, error: null })) }
      return {
        select: () => query(() => ({ data: [], error: null })),
        upsert: () => {
          if (table === 'invoices') posts++
          return query(() => ({ data: [], error: null }))
        },
        update: () => query(() => ({ data: null, error: null })),
      }
    },
    rpc: () => query(() => ({ data: [], error: null })),
  } as unknown as SupabaseClient
  const state = {
    quotes: [], activity: {}, catalog: [], templates: [], equipment: [], photos: [], warranties: [], customers: [], jobs: [],
    invoices: [{
      id: 'inv-miss', number: 1090, status: 'unpaid', total: 0, items: [], payments: [],
      customer: { name: 'Legacy', phone: '', email: '', address: '' },
    }],
    settings: { businessName: 'QA', nextNumber: 10, nextInvoiceNumber: 1101 },
  } as unknown as SyncState
  store.set(KEY, JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const sync = new Sync(db, 'org', true, state, KEY, () => {}, () => {}, () => true, () => {})
  try {
    await sync.run()
    const start = Date.now()
    while ((sync.status.stuck ?? 0) === 0 && Date.now() - start < 20_000) {
      await new Promise((r) => setTimeout(r, 40))
    }
    expect(sync.status.stuck).toBe(1)
    expect(sync.status.pending).toBe(0)
    const held = posts
    await new Promise((r) => setTimeout(r, 400))
    expect(posts).toBe(held)
    expect(posts).toBeLessThan(12)
  } finally {
    sync.stop()
  }
})

it('holds a rejected empty invoice and its refused job instead of uploading forever', async () => {
  const { sync, state, uploaded } = setup((table, row) => {
    if (table === 'jobs' && row.id === 'j-bad') return true
    if (table === 'invoices' && row.id === 'inv-bad') return true
    return false
  })
  state.jobs.push({
    id: 'j-bad', status: 'paid', items: [],
    customer: { name: 'Pat', phone: '', email: '', address: '' },
  } as never)
  state.invoices.push({
    id: 'inv-bad', jobId: 'j-bad', status: 'paid', total: 0, items: [], number: 1100,
    customer: { name: 'Pat', phone: '', email: '', address: '' },
  } as never)
  await sync.run()
  expect(uploaded.jobs).toEqual(['j-empty'])
  expect(uploaded.invoices ?? []).toEqual([])
  expect(sync.status.pending).toBe(0)
  expect(sync.status.refused).toBeGreaterThanOrEqual(1)
  expect(sync.hasRefusedJobs()).toBe(true)
  expect(state.invoices.some((inv) => inv.id === 'inv-bad')).toBe(true)
})
