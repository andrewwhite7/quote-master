import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import {
  bindWrites,
  clearSuspect,
  markSuspect,
  pendingSave,
  photoTick,
  resetWriteGate,
  setWriteHolding,
  setWriteStopped,
  storageSync,
  writable,
} from '../../app/utils/writeGate'

const mem = new Map<string, string>()

afterEach(() => {
  resetWriteGate()
  mem.clear()
  vi.unstubAllGlobals()
})

function storage() {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, String(v)) },
    removeItem: (k: string) => { mem.delete(k) },
    clear: () => mem.clear(),
    key: () => null,
    length: 0,
  })
}

describe('write gate', () => {
  it('with suspect set, onStorage, the photo pump tick and a pending save all write nothing', () => {
    storage()
    setWriteHolding(true)
    setWriteStopped(false)
    const writes: string[] = []
    bindWrites({
      syncRun: () => { writes.push('storage'); localStorage.setItem('qm.co.sync', '{}') },
      persist: () => { writes.push('save'); localStorage.setItem('qm.co.quotes', '[]') },
      photoPump: () => { writes.push('photo'); localStorage.setItem('qm.co.photos', '[]') },
    })
    markSuspect()
    expect(writable()).toBe(false)
    vi.useFakeTimers()
    setTimeout(() => pendingSave(), 250)
    vi.advanceTimersByTime(250)
    storageSync()
    photoTick()
    expect(writes).toEqual([])
    expect(mem.size).toBe(0)
    vi.useRealTimers()

    clearSuspect()
    expect(writable()).toBe(true)
    storageSync()
    pendingSave()
    photoTick()
    expect(writes).toEqual(['storage', 'save', 'photo'])
    expect([...mem.keys()].sort()).toEqual(['qm.co.photos', 'qm.co.quotes', 'qm.co.sync'])
  })

  it('a direct persist writes nothing while suspect and resumes after the hold is confirmed', () => {
    storage()
    setWriteHolding(true)
    setWriteStopped(false)
    markSuspect()
    const state = {
      quotes: [], activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sync = new Sync({} as SupabaseClient, 'org', true, state, 'qm.gate.sync', () => {}, () => {}, writable)
    sync.persist()
    expect(mem.has('qm.gate.sync')).toBe(false)
    clearSuspect()
    sync.persist()
    expect(mem.has('qm.gate.sync')).toBe(true)
    sync.stop()
  })
})
