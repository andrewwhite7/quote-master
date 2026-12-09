import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { claimLocalData } from '../../app/composables/useStore'
import { Sync, type SyncState } from '../../app/utils/sync'
import { syncChipFor } from '../../app/utils/syncChip'
import type { Job } from '../../app/utils/types'

// #204: the owner's local data survived a switch to the technician in the same
// company, and the tech's refused job upserts left the chip at "All synced".

const mem = new Map<string, string>()
function stubStorage() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() { return mem.size },
  })
  vi.stubGlobal('navigator', { onLine: true })
}
afterEach(() => { mem.clear(); vi.unstubAllGlobals() })

describe('a different person signing in on this browser (#204)', () => {
  it('clears the previous person\'s company data, keeps the tab-lock keys, and claims it', () => {
    stubStorage()
    for (const k of ['quotes', 'jobs', 'sync', 'sync.at', 'syncedFor', 'user', 'recentPicks']) mem.set(`qm.org.${k}`, 'x')
    mem.set('qm.org.user', 'owner-1')
    mem.set('qm.org.leader', 'L')
    mem.set('qm.org.handoff', 'H')
    mem.set('qm.other.jobs', 'keep')

    expect(claimLocalData('org', 'tech-1')).toBe(true)
    expect(mem.get('qm.org.user')).toBe('tech-1')
    expect(mem.has('qm.org.jobs')).toBe(false)
    expect(mem.has('qm.org.sync')).toBe(false)
    expect(mem.has('qm.org.syncedFor')).toBe(false)
    expect(mem.get('qm.org.leader')).toBe('L')
    expect(mem.get('qm.org.handoff')).toBe('H')
    expect(mem.get('qm.other.jobs')).toBe('keep')
  })

  it('leaves the same person\'s data alone, even in another role', () => {
    stubStorage()
    mem.set('qm.org.jobs', '[1]')
    mem.set('qm.org.user', 'owner-1')
    expect(claimLocalData('org', 'owner-1')).toBe(false)
    expect(mem.get('qm.org.jobs')).toBe('[1]')
  })

  it('a device from before this check falls back to the person in syncedFor', () => {
    stubStorage()
    mem.set('qm.org.jobs', '[1]')
    mem.set('qm.org.syncedFor', 'owner-1:owner')
    expect(claimLocalData('org', 'owner-1')).toBe(false)
    expect(mem.get('qm.org.jobs')).toBe('[1]')
    expect(mem.get('qm.org.user')).toBe('owner-1')
    mem.set('qm.org.user', 'owner-1')
    expect(claimLocalData('org', 'tech-1')).toBe(true)
    expect(mem.has('qm.org.jobs')).toBe(false)
  })

  it('first sign-in on a device with data and no owner on record adopts it', () => {
    stubStorage()
    mem.set('qm.org.jobs', '[1]')
    expect(claimLocalData('org', 'tech-1')).toBe(false)
    expect(mem.get('qm.org.jobs')).toBe('[1]')
    expect(mem.get('qm.org.user')).toBe('tech-1')
  })
})

const job = (id: string, assigneeId: string): Job => ({
  id, createdAt: '2026-12-04T15:00:00.000Z', updatedAt: '2026-12-04T16:00:00.000Z', status: 'scheduled',
  customer: { name: 'Pat', phone: '', email: '', address: '' }, serviceAddress: '', description: '',
  items: [{ id: 'l1', name: 'Springs', qty: 1, price: 0 }], scheduledDate: '', arrivalWindow: '', assigneeId, assigneeName: '',
} as Job)

function techDb(refuse: boolean, jobRows: () => unknown[] = () => []) {
  const reply = (data: unknown, error: unknown = null) => {
    const p = Promise.resolve({ data, error })
    return Object.assign(p, { abortSignal: () => p })
  }
  return {
    rpc: (name: string, args?: Record<string, unknown>) => {
      if (name === 'tech_upsert_job') {
        return refuse ? reply(null, { code: '42501', message: 'not assigned to this job' }) : reply([{ id: String(args?.p_id), rev: 1 }])
      }
      if (name === 'tech_job_rows') return reply(jobRows())
      return reply([])
    },
    from: () => {
      const b: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal']) b[m] = () => b
      b.single = () => Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
      b.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res)
      return b
    },
  } as unknown as SupabaseClient
}
const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }
const stateWith = (jobs: Job[]) => ({
  quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs, invoices: [], equipment: [], photos: [], warranties: [],
  settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
}) as unknown as SyncState

describe('a refused job upsert raises the chip (#204)', () => {
  it('counts the refused job, shows "needs attention", and survives a reload', async () => {
    stubStorage()
    mem.set('qm.org.sync', JSON.stringify({ first: false, lastPull: { jobs: 'x' }, rev: {}, base: {}, role: 'tech', synced: emptySynced, settings: '' }))
    const state = stateWith([job('j1', 'someone-else')])
    const notes: string[] = []
    const sync = new Sync(techDb(true), 'org', false, state, 'qm.org.sync', () => {}, () => {}, () => true, (t) => notes.push(t))
    await sync.run()

    expect(state.jobs).toEqual([])
    expect(notes).toEqual(["Job reassigned. Your offline changes weren't saved."])
    expect(sync.status.pending).toBe(0)
    expect(sync.status.refused).toBe(1)
    expect(syncChipFor(sync.status)).toMatchObject({ kind: 'refused', label: '1 change needs attention' })

    const reloaded = new Sync(techDb(true), 'org', false, stateWith([]), 'qm.org.sync', () => {}, () => {}, () => true)
    expect(reloaded.status.refused).toBe(1)
  })

  it('clears once the office gives the job back and a pull downloads it', async () => {
    stubStorage()
    mem.set('qm.org.sync', JSON.stringify({ first: false, lastPull: { jobs: 'x' }, rev: {}, base: {}, role: 'tech', synced: emptySynced, settings: '', refusedJobs: { j1: { at: '2026-12-04T16:00:00.000Z' } } }))
    const back = { id: 'j1', data: job('j1', 'tech-1'), deleted: false, updated_at: '2026-12-09T00:00:00Z', rev: 2 }
    const state = stateWith([])
    const sync = new Sync(techDb(false, () => [back]), 'org', false, state, 'qm.org.sync', () => {}, () => {}, () => true)
    expect(sync.status.refused).toBe(1)
    await sync.run()
    expect(state.jobs.map((j) => j.id)).toEqual(['j1'])
    expect(sync.status.refused).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
  })
})
