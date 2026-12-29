import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import { JOB_CUSTOMER_REQUIRED } from '../../app/utils/jobCustomer'
import type { Job } from '../../app/utils/types'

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
  userId: 'owner-1', email: 'owner@example.com', orgId: 'org-customer-gate', orgName: 'Example Co',
  role: 'admin', displayName: 'Owner', onboarded: true,
})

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
  vi.stubGlobal('useSupabaseClient', () => fakeDb())
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
}

function fakeDb() {
  const builder = () => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal', 'delete', 'update', 'upsert']) b[m] = () => b
    b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1001, next_invoice_number: 1001 }, error: null })
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
    return b
  }
  const auth = { getSession: async () => ({ data: { session: { user: { id: 'owner-1' } } } }) }
  return { auth, from: builder, rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) } } as unknown as SupabaseClient
}

function namelessJob(): Job {
  const { blankJob } = useStore()
  const job = blankJob()
  job.description = 'Spring replacement'
  job.items = [{ id: 'li-1', name: 'Standard Springs', qty: 1, price: 400, catalogId: 'spr-1' }]
  job.status = 'in_progress'
  return job
}

it('refuses to invoice or complete a job with no customer', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob, ensureWarrantiesForJob, state } = useStore()
  const saved = addJob(namelessJob())
  expect(() => invoiceJob(saved)).toThrow(JOB_CUSTOMER_REQUIRED)
  expect(() => ensureWarrantiesForJob(saved)).toThrow(JOB_CUSTOMER_REQUIRED)
  expect(state.invoices).toHaveLength(0)
  expect(saved.status).toBe('in_progress')
})

it('addJob reuses QA566 Pat Matchson when the job is QA566 Pat with the same phone and uppercased email', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, blankJob, state } = useStore()
  state.customers.push({
    id: 'c-qa566', name: 'QA566 Pat Matchson', phone: '555-0101-566',
    email: 'qa566.pat@example.com', address: '', notes: '', createdAt: '2026-12-29T00:00:00.000Z',
  })
  const job = blankJob()
  job.customer = { name: 'QA566 Pat', phone: '555-0101-566', email: 'QA566.PAT@EXAMPLE.COM', address: '' }
  job.description = 'Spring check'
  job.items = [{ id: 'li-1', name: 'Service call', qty: 1, price: 80 }]
  const saved = addJob(job)
  expect(saved.customerId).toBe('c-qa566')
  expect(state.customers.filter((c) => c.phone === '555-0101-566' || c.email.toLowerCase() === 'qa566.pat@example.com')).toHaveLength(1)
  expect(state.customers.find((c) => c.id === 'c-qa566')?.name).toBe('QA566 Pat Matchson')
})

it('invoices a job once a customer is attached, and a later correction updates the invoice and warranty', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob, syncJobCustomer, state } = useStore()
  const saved = addJob(namelessJob())
  saved.customer = { name: 'Pat Homeowner', phone: '469-555-0100', email: 'pat@example.com', address: '1 Main St' }
  const inv = invoiceJob(saved)
  expect(inv.customer.name).toBe('Pat Homeowner')
  expect(inv.customerId).toBeTruthy()
  expect(state.warranties[0]?.customer.name).toBe('Pat Homeowner')

  const previous = saved.customerId
  saved.customer = { name: 'Riley Homeowner', phone: '469-555-0199', email: 'riley@example.com', address: '9 Oak Ln' }
  saved.customerId = undefined
  syncJobCustomer(saved, previous)
  expect(inv.customer.name).toBe('Riley Homeowner')
  expect(inv.customer.email).toBe('riley@example.com')
  expect(inv.total).toBe(400)
  expect(state.warranties[0]?.customer.name).toBe('Riley Homeowner')
})
