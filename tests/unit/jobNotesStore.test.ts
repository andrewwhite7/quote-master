import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import { JOB_CUSTOMER_REQUIRED } from '../../app/utils/jobCustomer'
import { JOB_LINE_ITEMS_REQUIRED } from '../../app/utils/jobInvoice'
import type { Job } from '../../app/utils/types'
import { publicInvoice } from '../../server/utils/stripe'
import { assignmentEmail } from '../../server/utils/jobAssignmentNotify'
import { techReminderEmail, TECH_MORNING_OF } from '../../server/utils/techJobReminders'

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

const member = (role: Membership['role'] = 'admin'): Membership => ({
  userId: role === 'tech' ? 'tech-1' : 'owner-1',
  email: `${role}@example.com`, orgId: 'org-notes', orgName: 'Example Co',
  role, displayName: role, onboarded: true,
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

function namedJob(items: Job['items'] = [{ id: 'li-1', name: 'Service call', qty: 1, price: 89 }]): Job {
  const { blankJob } = useStore()
  const job = blankJob()
  job.customer = { name: 'Pat Homeowner', phone: '469-555-0100', email: 'pat@example.com', address: '1 Main St' }
  job.description = 'Diagnostic visit'
  job.items = items
  job.status = 'in_progress'
  return job
}

it('saves, edits, and clears job notes without copying customer or warranty notes', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, newCustomer, state } = useStore()
  const customer = newCustomer({ name: 'Pat Homeowner', phone: '', email: '', address: '' })
  customer.notes = 'Customer gate 9'
  const job = namedJob()
  job.customerId = customer.id
  job.notes = 'Park on the street'
  const saved = addJob(job)
  expect(saved.notes).toBe('Park on the street')
  saved.notes = 'Gate code 4411'
  expect(state.jobs[0]!.notes).toBe('Gate code 4411')
  saved.notes = ''
  expect(state.jobs[0]!.notes).toBe('')
  expect(state.customers[0]!.notes).toBe('Customer gate 9')
})

it('keeps very long notes on the job', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob } = useStore()
  const long = `Gate ${'x'.repeat(4000)}`
  const saved = addJob({ ...namedJob(), notes: long })
  expect(saved.notes).toBe(long)
})

it('refuses to invoice a job with no line items and does not issue a number or mark it paid', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob, state } = useStore()
  const saved = addJob(namedJob([]))
  const next = state.settings.nextInvoiceNumber
  expect(() => invoiceJob(saved)).toThrow(JOB_LINE_ITEMS_REQUIRED)
  expect(state.invoices).toHaveLength(0)
  expect(saved.status).toBe('in_progress')
  expect(saved.invoiceId).toBeUndefined()
  expect(state.settings.nextInvoiceNumber).toBe(next)
  expect(state.customers.filter((c) => c.name === 'Pat Homeowner')).toHaveLength(1)
  expect(() => invoiceJob(saved)).toThrow(JOB_LINE_ITEMS_REQUIRED)
  expect(state.customers.filter((c) => c.name === 'Pat Homeowner')).toHaveLength(1)
  expect(state.settings.nextInvoiceNumber).toBe(next)
})

it('still requires a customer before the line-item gate', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob } = useStore()
  const job = namedJob([])
  job.customer = { name: '', phone: '', email: '', address: '' }
  const saved = addJob(job)
  expect(() => invoiceJob(saved)).toThrow(JOB_CUSTOMER_REQUIRED)
})

it('invoices warranty or free work that has an explicit $0 line, and a second tap reuses that invoice', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob, state } = useStore()
  const saved = addJob(namedJob([{ id: 'li-0', name: 'Warranty callback', qty: 1, price: 0 }]))
  const first = invoiceJob(saved)
  const second = invoiceJob(saved)
  expect(second.id).toBe(first.id)
  expect(state.invoices).toHaveLength(1)
  expect(first.total).toBe(0)
  expect(first.status).toBe('paid')
  expect(saved.status).toBe('paid')
  expect(first.items.map((item) => item.name)).toEqual(['Warranty callback'])
})

it('returns an existing empty invoice so old records keep working', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob, state } = useStore()
  const saved = addJob(namedJob([]))
  const now = new Date().toISOString()
  const inv = {
    id: 'inv-old', number: 1016, createdAt: now, updatedAt: now, status: 'paid' as const,
    jobId: saved.id, customer: { ...saved.customer }, serviceAddress: '', description: saved.description,
    items: [], total: 0, payments: [],
  }
  state.invoices.unshift(inv)
  saved.invoiceId = inv.id
  saved.status = 'paid'
  expect(invoiceJob(saved).id).toBe('inv-old')
  expect(state.invoices).toHaveLength(1)
})

it('does not copy job notes onto the invoice or the customer-facing invoice payload', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { addJob, invoiceJob } = useStore()
  const saved = addJob({ ...namedJob(), notes: 'Internal gate code 4411' })
  const inv = invoiceJob(saved)
  expect(inv).not.toHaveProperty('notes')
  expect(JSON.stringify(inv)).not.toContain('Internal gate code 4411')
  expect(JSON.stringify(publicInvoice(inv.number, inv))).not.toContain('Internal gate code 4411')
})

it('includes job notes on technician assignment and reminder mail', () => {
  const job = {
    customer: { name: 'Pat', phone: '555' },
    serviceAddress: '1 Main',
    description: 'Diagnostic',
    notes: 'Gate code 4411',
    scheduledDate: '2026-12-29',
    arrivalWindow: '8-10 AM',
  }
  const assigned = assignmentEmail({ business: 'Acme', jobId: 'j1', job, origin: 'https://app.example.test' })
  expect(assigned.text).toContain('Notes: Gate code 4411')
  const reminder = techReminderEmail({
    type: TECH_MORNING_OF, business: 'Acme', jobId: 'j1', job, origin: 'https://app.example.test',
  })
  expect(reminder.text).toContain('Notes: Gate code 4411')
})

it('lets a tech keep job notes on a job they can open', async () => {
  stubApp()
  await initStore(member('tech'))
  currentSync()?.stop()
  const { addJob, state } = useStore()
  const saved = addJob({ ...namedJob(), notes: 'Dog in the yard', assigneeId: 'tech-1' })
  expect(saved.notes).toBe('Dog in the yard')
  expect(state.jobs[0]!.partsCost).toBeUndefined()
})
