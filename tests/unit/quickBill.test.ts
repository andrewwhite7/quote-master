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
