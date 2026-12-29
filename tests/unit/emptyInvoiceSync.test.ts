import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import { JOB_LINE_ITEMS_REQUIRED } from '../../app/utils/jobInvoice'
import type { Job } from '../../app/utils/types'

// After a blocked Complete & invoice on an empty job, the customer and job
// must upload on the normal sync timer. Related to #553.

vi.mock('../../app/utils/tabLock', async () => {
  const { ref } = await import('vue')
  return {
    otherTab: ref(false),
    claimTab: async (_org: string, hooks: { onGranted: () => void }) => { hooks.onGranted(); return true },
    releaseTabLock: () => {},
    handoffTab: async () => {},
    confirmStillHolder: async () => true,
    tabClaimPending: () => false,
  }
})
vi.mock('../../app/composables/usePhotos', () => ({
  startPhotoSync: async () => {},
  stopPhotoSync: () => {},
  photoPumpSettled: async () => {},
  retryFailedPhotos: async () => {},
}))

const mem = new Map<string, string>()
afterEach(() => { closeStore(); mem.clear(); vi.unstubAllGlobals() })

const member = (): Membership => ({
  userId: 'owner-1', email: 'owner@example.com', orgId: 'org-empty-sync', orgName: 'Example Co',
  role: 'admin', displayName: 'Owner', onboarded: true,
})

type Row = { id: string, data: Record<string, unknown>, deleted: boolean, updated_at: string, rev?: number, number?: number, position?: number }

function memoryDb() {
  const tables: Record<string, Map<string, Row>> = {}
  const table = (name: string) => (tables[name] ??= new Map())
  const org = { settings: { businessName: 'Example Co' }, next_quote_number: 1001, next_invoice_number: 1100, tech_claim_enabled: false }
  const from = (name: string) => {
    let pending: Row[] | null = null
    const b: Record<string, unknown> = {}
    const result = () => {
      if (name === 'organizations') return { data: org, error: null }
      if (pending) return { data: pending, error: null }
      return { data: [...table(name).values()], error: null }
    }
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
    b.single = () => Promise.resolve(result())
    b.upsert = (rows: Array<{ id: string, data: Record<string, unknown>, number?: number, position?: number }>) => {
      pending = rows.map((r) => {
        const prev = table(name).get(r.id)
        const saved: Row = {
          id: r.id, data: r.data, deleted: false, updated_at: new Date().toISOString(),
          rev: (prev?.rev ?? 0) + 1, number: r.number, position: r.position,
        }
        table(name).set(r.id, saved)
        return saved
      })
      return b
    }
    b.update = () => b
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
    return b
  }
  const auth = { getSession: async () => ({ data: { session: { user: { id: 'owner-1' }, access_token: 't' } } }) }
  return { auth, from, rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) } } as unknown as SupabaseClient
}

function stubApp() {
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  }
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('useSupabaseClient', () => memoryDb())
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
  vi.stubGlobal('$fetch', async () => ({}))
}

async function waitSynced(ms: number) {
  const sync = currentSync()!
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (sync.status.pending === 0 && sync.status.state === 'idle') return
    await new Promise((r) => setTimeout(r, 40))
  }
}

it('returns pending to 0 after a blocked empty-job invoice, without a reload', async () => {
  stubApp()
  await initStore(member())
  await waitSynced(5000)
  const { newCustomer, addJob, invoiceJob, blankJob, state } = useStore()
  const customer = newCustomer({ name: 'QA2-561R Sync', phone: '', email: '', address: '' })
  const job = blankJob()
  job.customerId = customer.id
  job.customer = { name: customer.name, phone: '', email: '', address: '' }
  job.description = 'Scheduled diagnostic'
  const saved = addJob(job as Job)
  expect(() => invoiceJob(saved)).toThrow(JOB_LINE_ITEMS_REQUIRED)
  expect(state.invoices).toHaveLength(0)
  expect(saved.status).toBe('scheduled')
  await vi.waitFor(() => {
    expect(currentSync()!.status.pending).toBe(0)
    expect(currentSync()!.status.state).toBe('idle')
  }, { timeout: 8000, interval: 50 })
})

it('does not keep rewriting a pre-existing empty unpaid invoice', async () => {
  const invoicePosts: string[] = []
  const stored = new Map<string, { id: string, data: Record<string, unknown>, deleted: boolean, updated_at: string, rev: number, number: number }>()
  const emptyInvoice = (id: string, number: number) => ({
    id, number, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    status: 'unpaid', jobId: `j-${id}`, customer: { name: 'Legacy', phone: '', email: '', address: '' },
    serviceAddress: '', description: 'Diagnostic', items: [], total: 0, payments: [],
  })
  for (const [id, number] of [['mxz8hleyob97tq', 1090], ['mxz9c1jwip3ute', 1091]] as const) {
    stored.set(id, { id, data: emptyInvoice(id, number), deleted: false, updated_at: '2026-12-01T00:00:00.000Z', rev: 4, number })
  }
  const from = (name: string) => {
    let pending: unknown = null
    const b: Record<string, unknown> = {}
    const result = () => {
      if (name === 'organizations') return { data: { settings: { businessName: 'Example Co' }, next_quote_number: 1001, next_invoice_number: 1100 }, error: null }
      if (pending) return { data: pending, error: null }
      if (name === 'invoices') return { data: [...stored.values()], error: null }
      return { data: [], error: null }
    }
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
    b.single = () => Promise.resolve(result())
    b.upsert = (rows: Array<{ id: string, data: Record<string, unknown>, number?: number, rev?: number }>) => {
      if (name === 'invoices') invoicePosts.push(...rows.map((r) => r.id))
      pending = rows.map((r) => {
        const prev = stored.get(r.id)
        // Same rule as normalize_invoice_payments: $0 with no payment stays unpaid.
        const data = { ...r.data }
        const payments = Array.isArray(data.payments) ? data.payments : []
        if (name === 'invoices' && payments.length === 0) data.status = 'unpaid'
        const saved = { id: r.id, data, deleted: false, updated_at: new Date().toISOString(), rev: (prev?.rev ?? 0) + 1, number: r.number ?? prev?.number ?? 0 }
        if (name === 'invoices') stored.set(r.id, saved)
        return saved
      })
      return b
    }
    b.update = () => b
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej)
    return b
  }
  stubApp()
  vi.stubGlobal('useSupabaseClient', () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: 'owner-1' }, access_token: 't' } } }) },
    from,
    rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) },
  }))
  mem.set('qm.org-empty-sync.owner-1.invoices', JSON.stringify([emptyInvoice('mxz8hleyob97tq', 1090), emptyInvoice('mxz9c1jwip3ute', 1091)]))
  await initStore(member())
  await vi.waitFor(() => {
    expect(currentSync()!.status.pending).toBe(0)
    expect(currentSync()!.status.state).toBe('idle')
  }, { timeout: 8000, interval: 50 })
  const posts = invoicePosts.length
  await new Promise((r) => setTimeout(r, 1500))
  expect(invoicePosts.length).toBe(posts)
  expect(currentSync()!.status.pending).toBe(0)
  expect(useStore().state.invoices.map((inv) => inv.status)).toEqual(['unpaid', 'unpaid'])
})
