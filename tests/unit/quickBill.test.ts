import { publicInvoice } from '../../server/utils/stripe'
import { balanceOf } from '../../app/utils/payments'
import { jobTotal } from '../../app/utils/jobs'
import { toShared } from '../../app/utils/share'
import { publicCustomerQuote } from '../../app/utils/estimatePresent'
import { customerQuoteHash, optionPrice, snapshotProblem } from '../../server/utils/links'
import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import type { Job } from '../../app/utils/types'

// Quick bill (#350): one completed job, one linked invoice, and no invoice
// that was never attached to a saved job. Amounts stay in cents.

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
  userId: 'owner-1', email: 'owner@example.com', orgId: 'org-quick', orgName: 'Example Co',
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

function draft(name: string, source?: Job['source']): Job {
  const { blankJob } = useStore()
  const job = blankJob()
  job.customer = { name, phone: '', email: '', address: '' }
  job.description = ''
  job.status = 'completed'
  job.completedAt = '2025-11-09T18:00:00.000Z'
  job.items = [{ id: 'li-1', name: 'Repair', qty: 2, price: 99.99 }]
  if (source) job.source = source
  return job
}

/** The page clones the form, then invoices the saved job. A second tap reuses it. */
function bill(job: Job) {
  const { state, addJob, invoiceJob } = useStore()
  const copy = structuredClone(job)
  copy.source = 'quick-bill'
  copy.status = 'completed'
  const saved = state.jobs.find((j) => j.id === copy.id)
  return invoiceJob(saved ?? addJob(copy))
}

it('quick bill is one job, one invoice, backdated, in cents, and undo still restores a jobless invoice', async () => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { state, invoiceJob, deleteInvoice, addJob } = useStore()

  const unsaved = draft('Pat Example')
  expect(() => invoiceJob(unsaved)).toThrow(/Save the job/)
  expect(state.invoices).toHaveLength(0)
  expect(state.jobs).toHaveLength(0)

  const job = draft('Pat Example', 'quick-bill')
  const first = bill(job)
  const second = bill(job)
  expect(second.id).toBe(first.id)
  expect(state.jobs).toHaveLength(1)
  expect(state.invoices).toHaveLength(1)
  expect(state.jobs[0]).toMatchObject({
    id: job.id, source: 'quick-bill', status: 'invoiced', invoiceId: first.id, completedAt: '2025-11-09T18:00:00.000Z',
  })
  expect(first.jobId).toBe(job.id)
  expect(first.createdAt).toBe('2025-11-09T18:00:00.000Z')
  expect(first.description).toBe('')
  expect(first.items.map((item) => item.name)).toEqual(['Repair'])
  expect(Math.round(first.total * 100)).toBe(19998)
  expect(Number.isSafeInteger(Math.round(first.total * 100))).toBe(true)

  // A normal invoice keeps the time it was created, even if the job has a completion date.
  const normal = draft('Sam Example')
  delete normal.source
  const saved = addJob(normal)
  const ordinary = invoiceJob(saved)
  expect(ordinary.createdAt).not.toBe(normal.completedAt)
  expect(state.jobs.filter((j) => j.invoiceId === ordinary.id)).toHaveLength(1)

  const undoOrdinary = deleteInvoice(ordinary.id)
  expect(saved.status).toBe('completed')
  expect(saved.invoiceId).toBeUndefined()
  undoOrdinary()
  expect(saved.invoiceId).toBe(ordinary.id)
  expect(saved.status).toBe('invoiced')

  // The invoice's job is already gone: undo still puts the invoice back.
  const quick = state.jobs.find((j) => j.id === job.id)!
  state.jobs.splice(state.jobs.indexOf(quick), 1)
  const undoQuick = deleteInvoice(first.id)
  expect(state.invoices.some((inv) => inv.id === first.id)).toBe(false)
  undoQuick()
  expect(state.invoices.some((inv) => inv.id === first.id)).toBe(true)
})

it.each([
  ['percent', 100, 799],
  ['percent', 10, 979],
  ['amount', 50, 949],
] as const)('carries a %s discount of %s from approval through payment', async (type, value, expected) => {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
  const { state, newQuote, markApproved, invoiceJob, setDeposit, recordPayment } = useStore()
  const quote = newQuote()
  quote.customer = { name: 'Pat Example', phone: '', email: '', address: '' }
  quote.showItems = true
  quote.options = [{
    id: 'option', tier: '', name: 'Repair', features: [],
    items: [
      { id: 's', name: 'High-cycle springs', qty: 1, price: 799 },
      { id: 'r', name: 'Premium rollers', qty: 2, price: 100, discount: { type, value } },
    ],
  }]
  const snapshot = toShared(quote, state.settings)
  expect(snapshotProblem(snapshot)).toBeNull()
  expect(customerQuoteHash(snapshot)).toBe(customerQuoteHash(quote))
  expect(optionPrice(snapshot.o[0]!)).toBe(expected)
  const customer = publicCustomerQuote(snapshot)
  expect(customer.si).toBe(false)
  expect(customer.o[0]).toMatchObject({ total: expected })
  expect(customer.o[0]!.items[1]).toEqual({ name: 'Premium rollers', qty: 2, description: undefined })
  const job = markApproved(quote, 'option', { userId: 'owner', name: 'Owner' })!
  expect(quote.approval?.total).toBe(expected)
  expect(jobTotal(job)).toBe(expected)
  const inv = invoiceJob(job)
  expect(inv.total).toBe(expected)
  expect(inv.items.map(i => i.name)).toEqual(['High-cycle springs', 'Premium rollers'])
  job.items[1]!.discount!.value = 0
  expect(invoiceJob(job).total).toBe(expected)
  expect(inv.items[1]!.discount?.value).toBe(value)
  setDeposit(inv, 'percent', 50)
  expect(inv.deposit?.amount).toBe(expected / 2)
  const customerInvoice = publicInvoice(inv.number, inv)
  expect(customerInvoice.items).toEqual([{ name: 'High-cycle springs', qty: 1 }, { name: 'Premium rollers', qty: 2 }])
  expect(customerInvoice.deposit?.due).toBe(expected / 2)
  recordPayment(inv, 'cash', expected / 2, 'Owner')
  expect(balanceOf(inv)).toBe(expected / 2)
  recordPayment(inv, 'cash', expected / 2, 'Owner')
  expect(inv.status).toBe('paid')
  expect(balanceOf(inv)).toBe(0)
})
