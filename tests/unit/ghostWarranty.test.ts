import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import { reconcileWarrantyState, warrantyIdForJob } from '../../app/utils/warranty'

// #200: a warranty the office soft-deleted must not be rebuilt from its
// completed job, whether the job is on this device when the delete arrives,
// arrives afterwards, or is reassigned off and back. Real Sync, real backfill.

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

const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }
const completedJob = {
  id: 'j1', status: 'completed', updatedAt: '2026-12-01T00:00:00Z', completedAt: '2026-12-01T00:00:00Z', customer: { name: 'A' },
  items: [{ id: 'l1', name: 'Spring', qty: 1, price: 100, warrantyMonths: 12 }],
}

function make(jobs: unknown[]) {
  store.set('qm.org.sync', JSON.stringify({ first: false, lastPull: {}, rev: {}, role: 'owner', synced: emptySynced, settings: '' }))
  const state = { quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs, invoices: [], equipment: [], photos: [], warranties: [], settings: {} } as unknown as SyncState
  const sync = new Sync({} as SupabaseClient, 'org', true, state, 'qm.org.sync', () => {})
  const merge = (rows: unknown[]) => (sync as unknown as { merge: (t: string, r: unknown[], f: boolean) => void }).merge('warranties', rows, false)
  const rebuild = () => reconcileWarrantyState(state as never, '2026-12-11T00:00:00Z', sync.refusedWarrantyIds())
  return { state, sync, merge, rebuild }
}
const deletedRow = { id: warrantyIdForJob('j1'), data: {}, deleted: true, rev: 5 }

describe('soft-deleted warranty is not resurrected (#200)', () => {
  it('control: with no delete seen, the backfill builds the warranty', () => {
    const { state, rebuild } = make([{ ...completedJob }])
    rebuild()
    expect(state.warranties.map((w) => w.id)).toEqual([warrantyIdForJob('j1')])
  })

  it('delete arrives while the job is on the device', () => {
    const { state, merge, rebuild } = make([{ ...completedJob }])
    merge([deletedRow])
    rebuild()
    expect(state.warranties).toHaveLength(0)
  })

  it('delete arrives before the job does (job pulled later)', () => {
    const { state, merge, rebuild } = make([])
    merge([deletedRow])
    state.jobs.push({ ...completedJob } as never)
    rebuild()
    expect(state.warranties).toHaveLength(0)
  })

  it('the mark survives the job being refused/reassigned off this device', async () => {
    const { state, sync, merge, rebuild } = make([{ ...completedJob }])
    merge([deletedRow])
    await (sync as unknown as { holdRefusedJob: (id: string) => Promise<void> }).holdRefusedJob('j1')
    state.jobs.push({ ...completedJob } as never)
    rebuild()
    expect(state.warranties).toHaveLength(0)
  })
})
