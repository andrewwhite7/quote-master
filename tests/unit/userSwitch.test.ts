import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { claimLocalData, closeStore, currentSync, endSignIn, flushPendingSaves, initStore, resumeAfterFailedSignIn, suspendForSignIn, useStore } from '../../app/composables/useStore'
import { isSignInLanding } from '../../app/utils/signInLanding'
import { adoptCompanyPhotos, deletePhoto, listPhotos, putPhoto, resetPhotoStoreForTests, setPhotoOwner, withPhotoOwner, type PhotoRecord } from '../../app/utils/photoStore'
import { Sync, type SyncState } from '../../app/utils/sync'
import { syncChipFor } from '../../app/utils/syncChip'
import type { Job } from '../../app/utils/types'
import type { Membership } from '../../app/composables/useSession'

// #204: a different person signing in on the same browser must never load or
// upload the previous person's records, and must never cost them their
// unsynced edits. Local data is keyed per person: qm.<org>.<user>.*

// A test can hold the tab claim open to stand in for the real, async one.
const claimGate = vi.hoisted(() => ({ wait: null as Promise<void> | null }))

// The tab lock needs real browser locks. Here this tab is always granted it.
vi.mock('../../app/utils/tabLock', async () => {
  const { ref } = await import('vue')
  return {
    otherTab: ref(false),
    claimTab: async (_org: string, hooks: { onGranted: () => void }) => { if (claimGate.wait) await claimGate.wait; hooks.onGranted(); return true },
    releaseTabLock: () => {},
    handoffTab: async () => {},
    confirmStillHolder: async () => true,
    tabClaimPending: () => false,
  }
})
const stopPhotos = vi.fn()
vi.mock('../../app/composables/usePhotos', () => ({ startPhotoSync: async () => {}, stopPhotoSync: () => stopPhotos(), photoPumpSettled: async () => {}, retryFailedPhotos: async () => {} }))

const mem = new Map<string, string>()
function stubStorage() {
  // Enumerable like a real Storage: length, key(i), and own keys for Object.keys.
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
}
afterEach(() => { claimGate.wait = null; closeStore(); mem.clear(); resetPhotoStoreForTests(); vi.unstubAllGlobals() })

describe('claiming local data (#204)', () => {
  it('moves per-company data under the person on record for it, and only them', () => {
    stubStorage()
    for (const k of ['quotes', 'jobs', 'sync', 'sync.at', 'syncedFor']) mem.set(`qm.org.${k}`, `v-${k}`)
    mem.set('qm.org.syncedFor', 'owner-1:owner')
    mem.set('qm.org.leader', 'L')

    // Someone else signs in first: nothing is moved, nothing is deleted.
    expect(claimLocalData('org', 'tech-1')).toBe(false)
    expect(mem.get('qm.org.jobs')).toBe('v-jobs')
    expect(mem.has('qm.org.tech-1.jobs')).toBe(false)

    expect(claimLocalData('org', 'owner-1')).toBe(true)
    expect(mem.get('qm.org.owner-1.jobs')).toBe('v-jobs')
    expect(mem.get('qm.org.owner-1.sync')).toBe('v-sync')
    expect(mem.get('qm.org.owner-1.sync.at')).toBe('v-sync.at')
    expect(mem.has('qm.org.jobs')).toBe(false)
    expect(mem.get('qm.org.leader')).toBe('L')
  })

  it('leaves data with no owner on record parked, for everyone', () => {
    stubStorage()
    mem.set('qm.org.jobs', '[1]')
    expect(claimLocalData('org', 'tech-1')).toBe(false)
    expect(mem.get('qm.org.jobs')).toBe('[1]')
    expect(mem.has('qm.org.tech-1.jobs')).toBe(false)
  })

  it('uses the recorded user key when there is one, and does not overwrite a person\'s own data', () => {
    stubStorage()
    mem.set('qm.org.user', 'owner-1')
    mem.set('qm.org.jobs', 'old')
    mem.set('qm.org.owner-1.sync', 'newer')
    mem.set('qm.org.owner-1.jobs', 'newer-jobs')
    expect(claimLocalData('org', 'owner-1')).toBe(false)
    expect(mem.get('qm.org.owner-1.jobs')).toBe('newer-jobs')
    expect(mem.get('qm.org.jobs')).toBe('old')
  })
})

const emptySynced = { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }
const member = (userId: string, role: Membership['role'] = 'admin'): Membership =>
  ({ userId, email: `${userId}@example.com`, orgId: 'org', orgName: 'Org', role, displayName: userId })

/** A database that records every upload and which person was signed in for it. */
function recordingDb(session: { user: string, offline: boolean }, uploads: Array<{ user: string, table: string, ids: string[] }>) {
  let sent: Array<{ id: string }> | null = null
  const builder = (table: string) => {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'range', 'gte', 'in', 'abortSignal', 'delete', 'update']) b[m] = () => b
    b.upsert = (rows: Array<{ id: string }>) => {
      uploads.push({ user: session.user, table, ids: rows.map((r) => r.id) })
      sent = rows
      return b
    }
    b.single = () => session.offline
      ? Promise.reject(new Error('offline'))
      : Promise.resolve({ data: { settings: {}, next_quote_number: 1, next_invoice_number: 1 }, error: null })
    b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      if (session.offline) return Promise.reject(new Error('offline')).then(res, rej)
      const data = sent ? sent.map((r) => ({ id: r.id, rev: 1, number: 1, data: r })) : []
      sent = null
      return Promise.resolve({ data, error: null }).then(res, rej)
    }
    return b
  }
  const auth = { getSession: async () => ({ data: { session: { user: { id: session.user } } } }) }
  return { auth, from: builder, rpc: () => { const p = Promise.resolve({ data: [], error: null }); return Object.assign(p, { abortSignal: () => p }) } } as unknown as SupabaseClient
}

function stubApp(session: { user: string, offline: boolean }, uploads: Array<{ user: string, table: string, ids: string[] }>) {
  stubStorage()
  vi.stubGlobal('useSupabaseClient', () => recordingDb(session, uploads))
  vi.stubGlobal('useAppToast', () => ({ show: () => {} }))
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('addEventListener', () => {})
  vi.stubGlobal('removeEventListener', () => {})
}

/** Person A's device state from before: one quote that never uploaded. */
function seedOwnerEdit(user: string) {
  mem.set(`qm.org.${user}.quotes`, JSON.stringify([{ id: 'q1', createdAt: '2020-01-01T00:00:00.000Z', title: 'offline edit', customer: { name: '', phone: '', email: '', address: '' }, items: [] }]))
  mem.set(`qm.org.${user}.sync`, JSON.stringify({ first: false, lastPull: {}, rev: {}, base: {}, role: 'admin', synced: emptySynced, settings: '' }))
}
const settle = () => new Promise<void>((r) => setTimeout(r, 0))

describe('switching people in the same tab (#204)', () => {
  it('keeps A\'s offline edit parked under A: B sees and uploads none of it, and A\'s edit syncs on return', async () => {
    const session = { user: 'A', offline: true }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')

    // A is signed in, offline, with the edit not yet uploaded.
    await initStore(member('A'))
    expect(useStore().state.quotes.map((q) => q.id)).toEqual(['q1'])
    expect(uploads).toEqual([])

    // B signs in on the same browser with no sign-out (same company, same role).
    session.user = 'B'
    session.offline = false
    await initStore(member('B'))
    await currentSync()!.run()
    await settle()
    expect(useStore().state.quotes).toEqual([])
    expect(uploads.filter((u) => u.ids.includes('q1'))).toEqual([])
    expect(mem.get('qm.org.B.quotes') ?? '[]').not.toContain('q1')
    // A's edit is still there, under A's key, outbox included.
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')
    expect(mem.has('qm.org.A.sync')).toBe(true)

    // A signs back in: the edit uploads, as A.
    session.user = 'A'
    await initStore(member('A'))
    expect(useStore().state.quotes.map((q) => q.id)).toEqual(['q1'])
    await currentSync()!.run()
    await settle()
    expect(uploads.filter((u) => u.table === 'quotes')).toEqual([{ user: 'A', table: 'quotes', ids: ['q1'] }])
  })

  it('goes through the claim path for another person with the same role (tech A to tech B)', async () => {
    const session = { user: 'A', offline: true }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    mem.set('qm.org.A.sync', JSON.stringify({ first: false, lastPull: {}, rev: {}, base: {}, role: 'tech', synced: emptySynced, settings: '' }))

    await initStore(member('A', 'tech'))
    const first = currentSync()
    // The 10 second membership refresh calls initStore again for the same person: no restart.
    await initStore(member('A', 'tech'))
    expect(currentSync()).toBe(first)

    session.user = 'B'
    await initStore(member('B', 'tech'))
    expect(currentSync()).not.toBe(first)
    expect(useStore().state.quotes).toEqual([])
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')
  })

  it('flushPendingSaves writes a debounced edit before the store closes', async () => {
    const session = { user: 'A', offline: true }
    stubApp(session, [])
    seedOwnerEdit('A')
    await initStore(member('A'))
    useStore().state.quotes[0]!.title = 'typed just now'
    await flushPendingSaves()
    closeStore(false)
    await initStore(member('A'))
    expect(useStore().state.quotes[0]?.title).toBe('typed just now')
  })

  it('a kept queue after closeStore(false) stays with A and is not uploaded as B', async () => {
    const session = { user: 'A', offline: true }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    await initStore(member('A'))
    closeStore(false)
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')

    session.user = 'B'
    session.offline = false
    await initStore(member('B'))
    await currentSync()!.run()
    await settle()
    expect(useStore().state.quotes).toEqual([])
    expect(uploads.filter((u) => u.ids.includes('q1'))).toEqual([])
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')
  })

  it('signing out deletes only that person\'s data, not another person\'s parked outbox', async () => {
    const session = { user: 'A', offline: true }
    stubApp(session, [])
    seedOwnerEdit('A')
    mem.set('qm.org.B.quotes', '[{"id":"b1"}]')
    await initStore(member('A'))
    closeStore(true)
    expect(mem.has('qm.org.A.quotes')).toBe(false)
    expect(mem.get('qm.org.B.quotes')).toBe('[{"id":"b1"}]')
  })
})

describe('the gap between verifyOtp and initStore (#210)', () => {
  it('stops A\'s sync before the session swaps, so nothing of A\'s goes out as B', async () => {
    const session = { user: 'A', offline: false }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    await initStore(member('A'))
    const a = currentSync()!
    stopPhotos.mockClear()

    suspendForSignIn()
    // verifyOtp lands: the client now speaks as B. A's sync was already stopped.
    session.user = 'B'
    await a.run()
    await settle()
    expect(stopPhotos).toHaveBeenCalled()
    expect(currentSync()).toBeNull()
    expect(uploads).toEqual([])
    // A's edit stays parked under A.
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')
  })

  it('does not restart A\'s sync from a membership refresh while the sign-in is open', async () => {
    const session = { user: 'A', offline: true }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    await initStore(member('A'))
    suspendForSignIn()
    session.user = 'B'
    session.offline = false
    // The 10 s refresh, focus and online events all end up here.
    await initStore(member('A'))
    await settle()
    expect(currentSync()).toBeNull()
    expect(uploads).toEqual([])

    // The page ends the sign-in and starts B's store: only then does one run.
    endSignIn()
    await initStore(member('B'))
    expect(currentSync()).not.toBeNull()
    expect(useStore().state.quotes).toEqual([])
  })

  it('cancels an init still waiting on the tab claim, so A never starts', async () => {
    const session = { user: 'A', offline: false }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    let release: () => void = () => {}
    claimGate.wait = new Promise<void>((r) => { release = r })

    const starting = initStore(member('A'))
    await settle()
    suspendForSignIn()
    session.user = 'B'
    release()
    await starting
    await settle()
    expect(currentSync()).toBeNull()
    expect(uploads).toEqual([])
  })

  it('suspends even when no store is open yet (the Google ?code landing)', async () => {
    const session = { user: 'A', offline: false }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    // A fresh page load: nothing started. confirm.vue suspends before exchanging the code.
    suspendForSignIn()
    await initStore(member('A'))
    await settle()
    expect(currentSync()).toBeNull()
    expect(uploads).toEqual([])
    endSignIn()
    await initStore(member('A'))
    expect(currentSync()).not.toBeNull()
  })

  it('knows the sign-in landing from its address', () => {
    expect(isSignInLanding('/confirm', '?code=abc&next=/')).toBe(true)
    expect(isSignInLanding('/confirm', '?token_hash=h&type=magiclink')).toBe(true)
    expect(isSignInLanding('/confirm', '')).toBe(false)
    expect(isSignInLanding('/confirm', '?error=denied')).toBe(false)
    expect(isSignInLanding('/', '?code=abc')).toBe(false)
  })

  it('refuses to push when the session is not this copy\'s person', async () => {
    const session = { user: 'A', offline: true }
    const uploads: Array<{ user: string, table: string, ids: string[] }> = []
    stubApp(session, uploads)
    seedOwnerEdit('A')
    await initStore(member('A'))
    const a = currentSync()!
    // The session swaps with no suspend (another tab signed B in), then A's sync runs.
    session.user = 'B'
    session.offline = false
    await a.run()
    await settle()
    expect(uploads).toEqual([])
    // A's engine is stopped for good: another run still sends nothing.
    session.user = 'A'
    await a.run()
    await settle()
    expect(uploads).toEqual([])
    expect(mem.get('qm.org.A.quotes')).toContain('offline edit')
  })

  it('starts the same person again when the sign-in fails', async () => {
    const session = { user: 'A', offline: true }
    stubApp(session, [])
    seedOwnerEdit('A')
    await initStore(member('A'))
    suspendForSignIn()
    expect(currentSync()).toBeNull()
    resumeAfterFailedSignIn()
    await settle()
    expect(currentSync()).not.toBeNull()
    expect(useStore().state.quotes.map((q) => q.id)).toEqual(['q1'])
  })
})

describe('the photo queue is per person (#204)', () => {
  const photo = (id: string): PhotoRecord => ({
    key: '', orgId: 'org', id, jobId: 'j1', contentType: 'image/jpeg', size: 1,
    takenAt: '2026-12-09T00:00:00.000Z', createdAt: '2026-12-09T00:00:00.000Z', status: 'queued', blob: new Blob(['x']),
  })

  it('B never lists A\'s queued photos, and A gets them back', async () => {
    setPhotoOwner('A')
    await putPhoto(photo('a1'))
    setPhotoOwner('B')
    expect(await listPhotos('org')).toEqual([])
    await putPhoto(photo('b1'))
    expect((await listPhotos('org')).map((r) => r.id)).toEqual(['b1'])
    setPhotoOwner('A')
    expect((await listPhotos('org')).map((r) => r.id)).toEqual(['a1'])
  })

  it('an upload still running when B signs in stays in A\'s queue: nothing in B\'s, and A gets it back', async () => {
    setPhotoOwner('A')
    const inFlight = { ...photo('a1'), owner: 'A', status: 'uploading' as const }
    await putPhoto(inFlight)
    // B signs in while A's upload is still in the air.
    setPhotoOwner('B')
    // The upload finishes and A's pump writes the record back.
    await putPhoto({ ...inFlight, status: 'uploaded', path: 'org/j1/a1.jpg', rowPending: true })
    // B has nothing to list, so no row is adopted into B's store.
    expect(await listPhotos('org')).toEqual([])
    setPhotoOwner('A')
    const mine = await listPhotos('org')
    expect(mine.map((r) => r.id)).toEqual(['a1'])
    expect(mine[0]).toMatchObject({ owner: 'A', status: 'uploaded', rowPending: true })
  })

  it('a new photo is stamped with its owner when it is created, so a mid-upload switch cannot move it to B', async () => {
    setPhotoOwner('A')
    // Built the way commitFiles builds it: no hand-set owner.
    const fresh = withPhotoOwner(photo('a1'))
    expect(fresh.owner).toBe('A')
    await putPhoto(fresh)
    setPhotoOwner('B')
    // The pump writes the same in-memory object back after the upload.
    await putPhoto({ ...fresh, status: 'uploaded', path: 'org/j1/a1.jpg', rowPending: true })
    expect(await listPhotos('org')).toEqual([])
    setPhotoOwner('A')
    expect((await listPhotos('org')).map((r) => r.id)).toEqual(['a1'])
  })

  it('removing A\'s finished upload uses A\'s owner, so B\'s own photos are untouched', async () => {
    setPhotoOwner('A')
    const a1 = { ...photo('a1'), owner: 'A' }
    await putPhoto(a1)
    setPhotoOwner('B')
    await putPhoto(photo('b1'))
    // A's pump finishes after the switch and forgets its record.
    await deletePhoto('org', 'a1', 'A')
    expect((await listPhotos('org')).map((r) => r.id)).toEqual(['b1'])
    setPhotoOwner('A')
    expect(await listPhotos('org')).toEqual([])
  })

  it('photos queued before the queue was per person go to the person on record, and nobody else', async () => {
    setPhotoOwner('')
    await putPhoto(photo('old1'))
    setPhotoOwner('B')
    expect(await listPhotos('org')).toEqual([])
    await adoptCompanyPhotos('org', 'A')
    setPhotoOwner('B')
    expect(await listPhotos('org')).toEqual([])
    setPhotoOwner('A')
    expect((await listPhotos('org')).map((r) => r.id)).toEqual(['old1'])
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
const stateWith = (jobs: Job[]) => ({
  quotes: [], activity: {}, customers: [], catalog: [], templates: [], jobs, invoices: [], equipment: [], photos: [], warranties: [],
  settings: { businessName: 'QA', nextNumber: 1, nextInvoiceNumber: 1 },
}) as unknown as SyncState
const techMeta = (extra: Record<string, unknown> = {}) => JSON.stringify({ first: false, lastPull: { jobs: 'x' }, rev: {}, base: {}, role: 'tech', synced: emptySynced, settings: '', ...extra })

describe('a refused job upsert raises the chip (#204)', () => {
  it('counts the refused job, shows "needs attention", and survives a reload', async () => {
    stubStorage()
    mem.set('qm.org.sync', techMeta())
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
    mem.set('qm.org.sync', techMeta({ refusedJobs: { j1: { at: '2026-12-04T16:00:00.000Z' } } }))
    const back = { id: 'j1', data: job('j1', 'tech-1'), deleted: false, updated_at: '2026-12-09T00:00:00Z', rev: 2 }
    const state = stateWith([])
    const sync = new Sync(techDb(false, () => [back]), 'org', false, state, 'qm.org.sync', () => {}, () => {}, () => true)
    expect(sync.status.refused).toBe(1)
    await sync.run()
    expect(state.jobs.map((j) => j.id)).toEqual(['j1'])
    expect(sync.status.refused).toBe(0)
    expect(syncChipFor(sync.status)).toBeNull()
  })

  it('keeps the mark across several sync runs while the job has not come back', async () => {
    stubStorage()
    mem.set('qm.org.sync', techMeta({ refusedJobs: { j1: { at: '2026-12-04T16:00:00.000Z' } } }))
    const sync = new Sync(techDb(false), 'org', false, stateWith([]), 'qm.org.sync', () => {}, () => {}, () => true)
    expect(sync.status.refused).toBe(1)
    await sync.run()
    expect(sync.status.refused).toBe(1)
    await sync.run()
    await sync.run()
    expect(sync.status.refused).toBe(1)
    expect(syncChipFor(sync.status)).toMatchObject({ kind: 'refused' })
    expect(Object.keys(JSON.parse(mem.get('qm.org.sync')!).refusedJobs)).toEqual(['j1'])
  })

  it('Dismiss clears the chip and stays cleared after a reload', async () => {
    stubStorage()
    mem.set('qm.org.sync', techMeta())
    const sync = new Sync(techDb(true), 'org', false, stateWith([job('j1', 'someone-else')]), 'qm.org.sync', () => {}, () => {}, () => true)
    await sync.run()
    expect(sync.status.refused).toBe(1)
    expect(sync.hasRefusedJobs()).toBe(true)

    sync.dismissRefusedJobs()
    expect(sync.status.refused).toBe(0)
    expect(sync.hasRefusedJobs()).toBe(false)
    expect(syncChipFor(sync.status)).toBeNull()

    const reloaded = new Sync(techDb(false), 'org', false, stateWith([]), 'qm.org.sync', () => {}, () => {}, () => true)
    expect(reloaded.status.refused).toBe(0)
  })
})
