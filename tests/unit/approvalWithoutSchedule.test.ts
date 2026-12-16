import { afterEach, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { closeStore, currentSync, initStore, useStore } from '../../app/composables/useStore'
import type { Membership } from '../../app/composables/useSession'
import { applyOptionalSchedule, refusalToSchedule } from '../../app/utils/approvalSchedule'
import { SCHEDULE_DATE_REQUIRED } from '../../app/utils/scheduleSheet'
import { reconcile } from '../../app/utils/sync'

// Approval with no schedule must stay the path that already shipped: one
// unscheduled job, no invoice, no payment, no deposit. Scheduling is a
// separate write and a refusal leaves that approval exactly as it was.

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
  userId: 'owner-1', email: 'owner@example.com', orgId: 'org-approval', orgName: 'Example Co',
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

async function ready() {
  stubApp()
  await initStore(member())
  currentSync()?.stop()
}

function quoteWithOption(name: string) {
  const { newQuote } = useStore()
  const q = newQuote()
  q.customer = { name, phone: '', email: '', address: '1 Main' }
  q.options = [{
    id: 'opt-1', tier: 'Good', name: 'Springs', features: [], warranty: '',
    items: [{ id: 'li-1', name: 'Springs', qty: 1, price: 400 }],
  }]
  return q
}

it('mark approved with no schedule makes one unscheduled job and no invoice or payment', async () => {
  await ready()
  const { state, markApproved, jobForQuote } = useStore()
  const q = quoteWithOption('Pat Example')

  const first = markApproved(q, 'opt-1', { userId: 'owner-1', name: 'Owner' })
  const again = markApproved(q, 'opt-1', { userId: 'owner-1', name: 'Owner' })

  expect(first?.id).toBe(`j_${q.id}`)
  expect(again).toBe(first)
  expect(state.jobs).toHaveLength(1)
  expect(jobForQuote(q.id)).toMatchObject({
    id: `j_${q.id}`,
    quoteId: q.id,
    status: 'scheduled',
    scheduledDate: '',
    arrivalWindow: '',
    assigneeId: '',
    customer: { name: 'Pat Example' },
  })
  expect(q.status).toBe('approved')
  expect(q.approval).toMatchObject({ via: 'owner', optionId: 'opt-1', total: 400, markedBy: 'Owner' })
  expect(state.invoices).toHaveLength(0)
  expect(state.jobs[0]).not.toHaveProperty('deposit')
})

it('a signed approval with no schedule also makes exactly one unscheduled job', async () => {
  await ready()
  const { state, ensureJobForApproval } = useStore()
  const q = quoteWithOption('Present Person')
  expect(ensureJobForApproval(q)).toBeUndefined()
  expect(state.jobs).toHaveLength(0)

  q.status = 'approved'
  q.approval = {
    optionId: 'opt-1', addOnIds: [], total: 400, signedName: 'Present Person',
    at: '2026-12-16T12:00:00.000Z', via: 'device',
  }
  const job = ensureJobForApproval(q)
  expect(ensureJobForApproval(q)).toBe(job)
  expect(state.jobs).toHaveLength(1)
  expect(job).toMatchObject({ id: `j_${q.id}`, scheduledDate: '', arrivalWindow: '', status: 'scheduled' })
  expect(state.invoices).toHaveLength(0)
})

it('a refused or skipped schedule leaves the approval and its unscheduled job unchanged', async () => {
  await ready()
  const { state, markApproved } = useStore()
  const q = quoteWithOption('Marked Person')
  const job = markApproved(q, 'opt-1', { userId: 'owner-1', name: 'Owner' })!
  const approval = structuredClone(q.approval)
  const status = q.status

  const problem = refusalToSchedule({
    date: '', role: 'admin', userId: 'owner-1', jobAssigneeId: '', nextAssigneeId: '',
  })
  expect(problem).toBe(SCHEDULE_DATE_REQUIRED)
  expect(applyOptionalSchedule(job, null, '2026-12-16T13:00:00.000Z')).toBeNull()

  expect(q.approval).toEqual(approval)
  expect(q.status).toBe(status)
  expect(job.scheduledDate).toBe('')
  expect(state.jobs).toHaveLength(1)
  expect(state.invoices).toHaveLength(0)
})

it('saving a schedule after approval changes the job date and not the approval', async () => {
  await ready()
  const { state, markApproved } = useStore()
  const q = quoteWithOption('Scheduled Later')
  const job = markApproved(q, 'opt-1', { userId: 'owner-1', name: 'Owner' })!
  const approval = structuredClone(q.approval)

  expect(refusalToSchedule({
    date: '2026-12-16', role: 'admin', userId: 'owner-1', jobAssigneeId: '', nextAssigneeId: '',
  })).toBe('')
  const next = applyOptionalSchedule(job, {
    scheduledDate: '2026-12-16', arrivalWindow: '10 AM–12 PM', assigneeId: '', assigneeName: '',
  }, '2026-12-16T13:00:00.000Z')
  expect(next).not.toBeNull()
  reconcile(job as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>)

  expect(job.scheduledDate).toBe('2026-12-16')
  expect(job.arrivalWindow).toBe('10 AM–12 PM')
  expect(q.approval).toEqual(approval)
  expect(q.status).toBe('approved')
  expect(state.jobs).toHaveLength(1)
  expect(state.jobs[0]?.id).toBe(`j_${q.id}`)
  expect(state.invoices).toHaveLength(0)
})
