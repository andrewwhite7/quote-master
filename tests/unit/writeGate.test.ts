import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { Sync, type SyncState } from '../../app/utils/sync'
import {
  bindWrites,
  bumpHideGen,
  clearSuspect,
  commitHeldEdits,
  currentHideGen,
  hiddenFlushMayWrite,
  isSuspect,
  markSuspect,
  noteDeferredSave,
  pendingSave,
  photoTick,
  resetWriteGate,
  setWriteHolding,
  setWriteStopped,
  storageSync,
  writable,
} from '../../app/utils/writeGate'
import { PHOTO_NOT_SAVED, enqueuePhotoWork, failPhotoWork, photoHoldError, replayPhotoWork, resetPhotoWork } from '../../app/utils/photoDefer'

const mem = new Map<string, string>()

afterEach(() => {
  resetWriteGate()
  resetPhotoWork()
  mem.clear()
  vi.useRealTimers()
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

  it('an edit during suspect is persisted right after a confirmed hold', () => {
    storage()
    setWriteHolding(true)
    setWriteStopped(false)
    bindWrites({
      persist: () => { localStorage.setItem('qm.co.quotes', JSON.stringify([{ title: 'edited' }])) },
    })
    markSuspect()
    noteDeferredSave()
    pendingSave()
    expect(mem.has('qm.co.quotes')).toBe(false)
    clearSuspect()
    commitHeldEdits()
    expect(JSON.parse(mem.get('qm.co.quotes')!)).toEqual([{ title: 'edited' }])
  })

  it('a photo taken while suspect is saved after confirm, or reported if the hold is lost', async () => {
    let saved = 0
    const kept = enqueuePhotoWork(async () => { saved += 1 })
    expect(saved).toBe(0)
    await replayPhotoWork()
    await kept
    expect(saved).toBe(1)

    const lost = enqueuePhotoWork(async () => { saved += 1 })
    failPhotoWork()
    await expect(lost).rejects.toThrow(PHOTO_NOT_SAVED)
    expect(photoHoldError.value).toBe(PHOTO_NOT_SAVED)
    expect(saved).toBe(1)
  })

  it('a voluntary Use here handoff rejects a queued photo add', async () => {
    let saved = 0
    const pending = enqueuePhotoWork(async () => { saved += 1 })
    // The flush:true handoff calls failPhotoWork() before it shows the pause screen.
    failPhotoWork()
    await expect(pending).rejects.toThrow(PHOTO_NOT_SAVED)
    expect(photoHoldError.value).toBe(PHOTO_NOT_SAVED)
    await replayPhotoWork()
    expect(saved).toBe(0)
  })

  it('a freeze or resume sets suspect before any await and blocks the hide flush until confirm', async () => {
    storage()
    vi.stubGlobal('navigator', { onLine: true })
    setWriteHolding(true)
    setWriteStopped(false)
    const captured = currentHideGen()
    // Hide: the lists are written, then suspect is set, and only then may the upload start.
    markSuspect()
    expect(isSuspect()).toBe(true)
    expect(writable()).toBe(false)
    expect(hiddenFlushMayWrite(captured, true)).toBe(true)

    let pushes = 0
    let releasePull: (value: unknown) => void = () => {}
    const chain = () => {
      const b: Record<string, unknown> = {}
      const self = () => b
      b.select = () => self()
      b.eq = () => self()
      b.order = () => self()
      b.limit = () => self()
      b.gte = () => self()
      b.in = () => self()
      b.abortSignal = () => self()
      b.upsert = () => { pushes += 1; return self() }
      b.update = () => { pushes += 1; return self() }
      b.single = () => new Promise((resolve) => { releasePull = resolve })
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
      return b
    }
    const state = {
      quotes: [{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sync = new Sync({ from: () => chain() } as unknown as SupabaseClient, 'org', true, state, 'qm.hide.sync', () => {}, () => {}, writable)
    const running = sync.run(() => hiddenFlushMayWrite(captured, true))
    // Resume or freeze: the in-flight run must not push, and a later run stays blocked while suspect.
    bumpHideGen()
    expect(hiddenFlushMayWrite(captured, true)).toBe(false)
    releasePull({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
    await running
    expect(pushes).toBe(0)
    expect(writable()).toBe(false)
    await sync.run()
    expect(pushes).toBe(0)
    clearSuspect()
    sync.stop()
  })

  it('hiding again during confirm does not push, and a finished hide flush records its log', async () => {
    storage()
    vi.stubGlobal('navigator', { onLine: true })
    setWriteHolding(true)
    setWriteStopped(false)
    const captured = currentHideGen()
    const couldWrite = writable()
    expect(couldWrite).toBe(true)
    markSuspect()
    let pushes = 0
    let hang = true
    let releasePull: (value: unknown) => void = () => {}
    const orgRow = { data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null }
    const chain = () => {
      const b: Record<string, unknown> = {}
      const self = () => b
      b.select = () => self()
      b.eq = () => self()
      b.order = () => self()
      b.limit = () => self()
      b.gte = () => self()
      b.in = () => self()
      b.abortSignal = () => self()
      b.upsert = () => { pushes += 1; return self() }
      b.update = () => { pushes += 1; return self() }
      b.single = () => hang ? new Promise((resolve) => { releasePull = resolve }) : Promise.resolve(orgRow)
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
      return b
    }
    const state = {
      quotes: [{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sync = new Sync({ from: () => chain() } as unknown as SupabaseClient, 'org', true, state, 'qm.rehide.sync', () => {}, () => {}, writable)
    const running = couldWrite
      ? sync.run(() => hiddenFlushMayWrite(captured, true))
      : Promise.resolve()
    // Resume confirm is in flight. The page hides again. holding is still true,
    // but the tab is already suspect, so background() must not start a new upload.
    bumpHideGen()
    expect(writable()).toBe(false)
    expect(isSuspect()).toBe(true)
    releasePull({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
    await running
    expect(pushes).toBe(0)
    expect(mem.has('qm.rehide.sync')).toBe(false)
    expect(isSuspect()).toBe(true)

    // A hide flush that is never interrupted still writes the sync log while suspect.
    hang = false
    clearSuspect()
    const fresh = currentHideGen()
    const again = writable()
    markSuspect()
    const done = again ? sync.run(() => hiddenFlushMayWrite(fresh, true)) : Promise.resolve()
    await done
    expect(pushes).toBeGreaterThan(0)
    expect(mem.has('qm.rehide.sync')).toBe(true)
    expect(isSuspect()).toBe(true)
    sync.stop()
  })

  it('a run already in progress does not push once the gate closes', async () => {
    storage()
    vi.stubGlobal('navigator', { onLine: true })
    setWriteHolding(true)
    setWriteStopped(false)
    let pushes = 0
    const chain = () => {
      const b: Record<string, unknown> = {}
      const self = () => b
      b.select = () => self()
      b.eq = () => self()
      b.order = () => self()
      b.limit = () => self()
      b.gte = () => self()
      b.in = () => self()
      b.abortSignal = () => self()
      b.upsert = () => { pushes += 1; return self() }
      b.update = () => { pushes += 1; return self() }
      b.single = () => {
        markSuspect()
        return Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
      }
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res, rej)
      return b
    }
    const state = {
      quotes: [{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z' }],
      activity: {}, customers: [], catalog: [], templates: [],
      jobs: [], invoices: [], equipment: [], photos: [],
      settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
    } as unknown as SyncState
    const sync = new Sync({ from: () => chain() } as unknown as SupabaseClient, 'org', true, state, 'qm.push.sync', () => {}, () => {}, writable)
    await sync.run()
    expect(pushes).toBe(0)
    expect(sync.status.state).not.toBe('syncing')
    sync.stop()
  })
})
