import { hasDiscount } from '../../shared/utils/linePricing'
import { nextTick, reactive, readonly, ref, watch, toRaw } from 'vue'
import type { AddOn, CatalogItem, Customer, Equipment, Invoice, Job, LineItem, PaymentMethod, Photo, Quote, QuoteActivity, QuoteOption, SavedCustomer, Settings, Template, WarrantyClaim, WarrantyRecord } from '~/utils/types'
import { customersForStorage, findCustomer, forgetDeletedCustomer, hasCustomerDetails, isDraftCustomer, pickDetails, readDeletedCustomers, rememberDeletedCustomer } from '~/utils/customers'
import { JOB_CUSTOMER_REQUIRED, jobHasCustomer, prepareJobCustomer, propagateJobCustomer, repairJobCustomers, requireJobCustomer } from '~/utils/jobCustomer'
import { JOB_LINE_ITEMS_REQUIRED, jobHasLineItems } from '~/utils/jobInvoice'
import { itemsTotal, uid, cloneOption, lineFromCatalog, linksTo, customerQuoteTitle, optionTotal, listedOptions } from '~/utils/helpers'
import { applyCatalogPush, isPushableQuote } from '~/utils/catalogPush'
import { applyPayment, applyVoid, depositAmountFor, paidTotal, paymentKey, paymentProblem, statusOf, voidPaymentProblem } from '~/utils/payments'
import { cloneDeposit, persistDepositWrite } from '~/utils/depositWrite'
import { defaultPricebook, initialCompanySettings } from '~/utils/seedGuard'
import { applyBrand } from '~/utils/brand'
import { activateUser, deactivateLocalDb, dget, dset, dwipe, flushLocalDb, idbFlagKey, onLocalDbWrite } from '~/utils/localDb'
import { Sync, sanitizeTechState, takeApproval, takePayment } from '~/utils/sync'
import { ensureWarrantyRecord, reconcileWarrantyState } from '~/utils/warranty'
import { dayKey } from '~/utils/jobs'
import { claimTab, confirmStillHolder, handoffTab, holdsTabLock, otherTab, releaseTabLock, tabClaimPending } from '~/utils/tabLock'
import { bindWrites, bumpHideGen, clearSuspect, commitHeldEdits, currentHideGen, deferInput, dropDeferredSave, hiddenFlushMayWrite, isSuspect, markSuspect, noteDeferredSave, pendingSave, photoTick, setWriteHolding, setWriteStopped, storageSync, writable } from '~/utils/writeGate'
import { clearPhotoHoldError, failPhotoWork, replayPhotoWork } from '~/utils/photoDefer'
import { photoPumpSettled, retryFailedPhotos, startPhotoSync, stopPhotoSync } from '~/composables/usePhotos'
import { adoptCompanyPhotos, setPhotoOwner } from '~/utils/photoStore'
import { sendAssignmentAlerts } from '~/utils/assignmentAlerts'
import { retryJobFinishedNotifications, sendJobFinishedNotifications } from '~/utils/jobFinishedNotify'
import { clearLocalOrgCaches } from '~/utils/accountCache'
import type { Membership } from './useSession'
import type { SupabaseClient } from '@supabase/supabase-js'

// The app reads and writes a local copy of the company's data (IndexedDB since
// #208, via utils/localDb.ts; localStorage on a browser without it; one key per
// collection, per person), so everything is instant and works
// offline. utils/sync.ts keeps it in step with the database.

interface State {
  quotes: Quote[]
  activity: Record<string, QuoteActivity>
  customers: SavedCustomer[]
  /** Ids of "+ Customer" drafts that must not persist until Save. */
  draftCustomerIds: string[]
  templates: Template[]
  catalog: CatalogItem[]
  jobs: Job[]
  invoices: Invoice[]
  equipment: Equipment[]
  photos: Photo[]
  warranties: WarrantyRecord[]
  settings: Settings
}

const COLLECTIONS = ['quotes', 'activity', 'customers', 'templates', 'catalog', 'jobs', 'invoices', 'equipment', 'photos', 'warranties', 'settings'] as const
/** Keys used before sign-in existed. Adopted by the first company signed into on this device. */
const LEGACY: Record<(typeof COLLECTIONS)[number], string> = { quotes: 'qm.quotes', activity: 'qm.activity', customers: 'qm.customers', templates: 'qm.templates', catalog: 'qm.catalog', jobs: 'qm.jobs', invoices: 'qm.invoices', equipment: 'qm.equipment', photos: 'qm.photos', warranties: 'qm.warranties', settings: 'qm.settings' }

let state: State | null = null
let sync: Sync | null = null
/** Quote open in the editor right now: its customer is saved when you leave it. */
let openQuoteId = ''
export function setOpenQuote(id: string) { openQuoteId = id }
let currentOrg = ''
let currentUser = ''
let currentRole: Membership['role'] | '' = ''
/** Customers deleted on this device this session, so a stale link can say so. */
const goneCustomers = new Map<string, SavedCustomer>()
/** This tab holds the company lock and is the only one allowed to write. */
let holding = false
const saveTimers = new Set<ReturnType<typeof setTimeout>>()

function hold(on: boolean) {
  holding = on
  setWriteHolding(on)
}

function clearSaveTimers() {
  for (const t of saveTimers) clearTimeout(t)
  saveTimers.clear()
}

/** Save the open quote's customer, write the lists, then stop every other write. All before any await. */
function background() {
  // A second hide while we are already suspect (the resume check is in flight)
  // must not start another upload. Only a tab that can write right now may.
  const couldWrite = writable()
  if (couldWrite && state && openQuoteId) {
    const q = state.quotes.find((item) => item.id === openQuoteId)
    if (q) saveCustomerOf(state, q)
  }
  if (couldWrite) { sync?.persist(); void flushLocalDb() }
  markSuspect()
  clearSaveTimers()
  if (!couldWrite) return
  const gen = currentHideGen()
  const stillHidden = () => hiddenFlushMayWrite(gen, vis() === 'hidden')
  void sync?.run(stillHidden)
}

const vis = () => (typeof document === 'undefined' ? 'visible' : document.visibilityState)

async function resumeAfterShow() {
  // Cut off the hide-time upload before the lock check. It must not push on wake.
  const gen = currentHideGen()
  bumpHideGen()
  if (!holding || vis() === 'hidden') return
  const ok = await confirmStillHolder()
  if (!ok || !holding) {
    // The pause screen replaces the app, so nothing else can be edited here.
    dropDeferredSave()
    failPhotoWork()
    otherTab.value = true
    return
  }
  // Hidden again during the check, or frozen: stay suspect and do not sync.
  // Read through `vis` so this check is not narrowed to the value from before the await.
  if (vis() === 'hidden') return
  if (currentHideGen() !== gen + 1) return
  clearSuspect()
  // Edits made while the check was in flight are still only in memory.
  commitHeldEdits()
  void replayPhotoWork()
  sync?.run()
  photoTick()
}

/** The real hide and resume path, so tests can drive it without a second copy. */
export function backgroundTab() { background() }
export function resumeTab() { return resumeAfterShow() }
export function attachWriter(next: Sync | null, on: boolean) {
  sync = next
  hold(on)
  setWriteStopped(false)
}

let generation = 0
/**
 * True from suspendForSignIn until the sign-in ends (endSignIn, a failed
 * sign-in, or sign-out). While it is set no store starts, so the 10 s
 * membership refresh and focus events cannot bring the previous person's sync
 * back under the new session (#210).
 */
let signingIn = false
let lastMembership: Membership | null = null
let inflight: Promise<void> | null = null
let inflightKey = ''
/** begin() is loading this person's data (async since #208): initStore must not start over. */
let hydratingKey = ''
/** The start in progress, so initStore resolves only once the store exists (as it did when starting was synchronous). */
let beginRun: Promise<void> | null = null
let lifeHooked = false
const stops: Array<() => void> = []

/** Company-level keys (the tab lock). Not data: shared by every person on this browser. */
const keyFor = (org: string, k: string) => `qm.${org}.${k}`
/** Data keys, per person: `qm.<org>.<user>.<name>`. One person's lists and outbox are never read or uploaded by another (#204). */
const userKey = (org: string, user: string, k: string) => `qm.${org}.${user}.${k}`
/** Per-company keys from before data was scoped per person. */
const COMPANY_DATA = [...COLLECTIONS, 'sync', 'sync.at', 'sync.parked', 'syncedFor'] as const

/**
 * Local data is stored per person within a company, so a different person
 * signing in on the same browser (without a sign-out in between, e.g. a QA or
 * session swap) never loads or uploads the previous person's records, and the
 * previous person's unsynced edits stay parked under their own key until they
 * sign in again (#204). Nothing is deleted here.
 *
 * Data written before this scoping sits under the company key. It is moved
 * under a person only when that person is the one on record for it (`user`, or
 * the person in `syncedFor`). With no owner on record, or someone else, it
 * stays where it is and is never loaded or pushed. Returns true if adopted.
 */
export function claimLocalData(orgId: string, userId: string): boolean {
  const owner = localStorage.getItem(keyFor(orgId, 'user')) ?? localStorage.getItem(keyFor(orgId, 'syncedFor'))?.split(':')[0] ?? ''
  if (!owner || owner !== userId) return false
  // A person who already has data of their own keeps it; the old copy is parked.
  if (localStorage.getItem(userKey(orgId, userId, 'sync')) !== null) return false
  let moved = false
  for (const name of COMPANY_DATA) {
    const v = localStorage.getItem(keyFor(orgId, name))
    if (v === null) continue
    localStorage.setItem(userKey(orgId, userId, name), v)
    localStorage.removeItem(keyFor(orgId, name))
    moved = true
  }
  localStorage.removeItem(keyFor(orgId, 'user'))
  return moved
}

function read<T>(key: string): T | null {
  try {
    const raw = dget(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

/**
 * False while this device's copy was last synced for someone else (another
 * person, or the same person in another role) and hasn't synced since: e.g.
 * a tech's copy has no invoices, so an owner signing in on that phone would
 * briefly see wrong money totals. Screens that show money wait for it.
 */
const confirmed = ref(true)
/** A message from sync that the person has to see (app.vue shows it as a toast). */
export const syncNotice = ref('')
/** True when the message in syncNotice stays up until the person dismisses it. */
export const syncNoticeSticky = ref(false)
/** Optional action on the current sync notice, such as restoring a replaced offline edit. */
export const syncNoticeAction = ref<{ label: string, run: () => void } | null>(null)
/** Bumped each time a new store state is built; app.vue keys the page on it. */
export const storeGen = ref(0)
/**
 * Set when begin() throws. The app shows a recoverable screen instead of a page
 * that would call useStore() with no sync. Nothing stored on this device is
 * touched when it happens.
 */
export const storeFailed = ref('')
/**
 * The live sync engine, or null before sign-in / after sign-out. For app
 * chrome that renders outside pages (SyncChip in app.vue), where useStore()
 * would throw because no page has set the store up yet.
 */
export function currentSync(): Sync | null { return sync }
// Suspected (not confirmed): two Sync instances can start on one reload (role
// change) and both report the same dropped copy; show it once. The cause is
// unverified, so this dedupes the symptom rather than fixing it.
let lastNotice = ''
let lastNoticeAt = 0

function ensureLife() {
  if (lifeHooked || typeof window === 'undefined') return
  lifeHooked = true
  // Coming back from the back-forward cache: claim again if this page gave
  // the lock up when it was frozen and nobody else is queued.
  addEventListener('pageshow', () => {
    if (holding) { void resumeAfterShow(); return }
    const m = lastMembership
    if (!m || tabClaimPending()) return
    void initStore(m)
  })
}

/**
 * Set up (or switch to) the local store and sync for a company. Called after sign-in.
 * Only the tab that holds this company's lock loads the lists and writes them.
 */
export function initStore(m: Membership): Promise<void> {
  ensureLife()
  if (signingIn) return Promise.resolve()
  const key =`${m.orgId}:${m.userId}:${m.role}`
  // The person counts too: another user signing in with the same role must go
  // through a full switch, not keep the previous person's lists in memory (#204).
  if (state && holding && currentOrg === m.orgId && currentUser === m.userId && currentRole === m.role) return Promise.resolve()
  if (!state && otherTab.value && currentOrg === m.orgId && currentUser === m.userId && currentRole === m.role && tabClaimPending()) return Promise.resolve()
  if (inflight && inflightKey === key) return inflight
  if (hydratingKey === key) return beginRun ?? Promise.resolve()
  // begin() already failed for this person. Retrying every 10 s (refreshMembership) would only repeat it.
  if (storeFailed.value && !state && currentOrg === m.orgId && currentUser === m.userId) return Promise.resolve()
  inflightKey = key
  const run = doInit(m).finally(() => { if (inflightKey === key) inflight = null })
  inflight = run
  return run
}

async function doInit(m: Membership) {
  const gen = ++generation
  const db = useSupabaseClient()
  const sameUser = currentUser === m.userId
  if (state && currentOrg === m.orgId && sameUser && m.role === 'tech' && currentRole !== 'tech') {
    // Park unsynced owner records first: sanitizing drops invoices and zeroes
    // job prices, which would lose them or upload $0 lines (#110).
    // If storage is full the park fails: leave the state as it is.
    if (!sync || sync.parkOwnerState()) {
      sanitizeTechState(state)
      sync?.persist()
    }
  } else if (state && holding && (!sameUser || currentOrg !== m.orgId)) {
    // Another person, or the same person opening another company. Save the
    // outgoing lists first so a debounced edit is not dropped on detach.
    sync?.persist()
  }
  // The queued writes must be on disk before the lock moves: the next holder
  // (another tab, or the next person) reads IndexedDB, not this tab's memory.
  await flushLocalDb()
  if (gen !== generation) return
  detach(false)
  releaseTabLock()
  // An upload still in the air belongs to the previous person. Let it finish
  // before the queue moves to the new owner (records also carry their owner).
  if (!sameUser) await photoPumpSettled()
  if (gen !== generation) return
  currentOrg = m.orgId
  currentUser = m.userId
  currentRole = m.role
  lastMembership = m

  const claimed = claimTab(m.orgId, {
    onGranted: () => { if (gen === generation) begin(m, db, gen) },
    onLost: async ({ flush }) => {
      if (gen !== generation) return
      if (!flush) {
        // Another tab already took over (a stale leader key). Writing now
        // would put this tab's old lists on top of theirs.
        hold(false)
        dropDeferredSave()
        failPhotoWork()
        sync?.stop()
        detach(false)
        otherTab.value = true
        return
      }
      // Use here: finish the upload already in flight, let the screen unmount
      // (it may still touch a quote), and write that final copy before the
      // other tab reads storage. A photo add still waiting on the resume
      // check must reject now, or it hangs on the pause screen.
      failPhotoWork()
      if (sync) { sync.pause(); await sync.drain() }
      if (gen !== generation) return
      otherTab.value = true
      await nextTick()
      if (gen !== generation) return
      if (holding) { sync?.persist(); await flushLocalDb() }
      detach(false)
      otherTab.value = true
    },
  })
  await claimed
  // Granted just now: wait for the data to load, so callers can use the store when this resolves.
  if (gen === generation && beginRun) await beginRun
}

/**
 * Start the store for this person. A throw here must not leave a half-built
 * store: state set with no sync makes every page's useStore() throw, and the
 * tab lock only logs an onGranted failure. Stop everything and release the
 * lock, write nothing, and leave every stored key as it was.
 */
function begin(m: Membership, db: SupabaseClient, gen: number) {
  if (gen !== generation || signingIn || (state && holding)) return
  const key = `${m.orgId}:${m.userId}:${m.role}`
  hydratingKey = key
  beginRun = (async () => {
    try {
      // Same first steps beginStore always took, on the lock this tab now holds.
      hold(true)
      setWriteStopped(false)
      adoptLocalData(m)
      // Move this person's data into IndexedDB on first start, then load it.
      await activateUser(m.orgId, m.userId)
      // The tab lock can be lost while loading (onLost does not bump generation).
      // otherTab stays true until beginStore finishes, including a Use here
      // takeover: aborting on that flag left the pause screen up with the lock
      // already held, so later Use here clicks did nothing.
      if (gen !== generation || !holding) return
      beginStore(m, db, gen)
    } catch (err) {
      console.error('Could not open the saved data on this device', err)
      if (gen !== generation) return
      detach(false)
      releaseTabLock()
      storeFailed.value = err instanceof Error && err.message ? err.message : 'Unknown error'
    } finally {
      if (hydratingKey === key) hydratingKey = ''
    }
  })()
}

/**
 * Pre-scoping data moves under this person, and data from before sign-in moves
 * into the first company. Both work on localStorage, so they only run for a
 * person not yet moved to IndexedDB: after the move the old keys are gone and
 * must not be adopted over the new copy.
 */
function adoptLocalData(m: Membership) {
  if (localStorage.getItem(idbFlagKey(m.orgId, m.userId)) === '1') return
  const k = (c: string) => userKey(m.orgId, m.userId, c)
  if (writable() && claimLocalData(m.orgId, m.userId)) void adoptCompanyPhotos(m.orgId, m.userId).catch(() => {})
  // Data made on this device before sign-in moves into the first company.
  if (!localStorage.getItem(k('quotes')) && localStorage.getItem(LEGACY.quotes) !== null) {
    for (const c of COLLECTIONS) {
      const v = localStorage.getItem(LEGACY[c])
      if (v !== null && writable()) localStorage.setItem(k(c), v)
      localStorage.removeItem(LEGACY[c])
    }
  }
}

/** Load from storage and start sync. Only called while this tab holds the lock, after activateUser. */
function beginStore(m: Membership, db: SupabaseClient, gen: number) {
  if (gen !== generation || signingIn || (state && holding)) return
  hold(true)
  setWriteStopped(false)
  clearSuspect()
  clearPhotoHoldError()
  const k = (c: string) => userKey(m.orgId, m.userId, c)
  const who = `${m.userId}:${m.role}`
  // Photo files queued on this device belong to the person who took them.
  setPhotoOwner(m.userId)
  confirmed.value = localStorage.getItem(k('syncedFor')) === who

  const s = reactive<State>({
    quotes: read<Quote[]>(k('quotes')) ?? [],
    customers: read<SavedCustomer[]>(k('customers')) ?? [],
    draftCustomerIds: [],
    activity: read<Record<string, QuoteActivity>>(k('activity')) ?? {},
    templates: read<Template[]>(k('templates')) ?? [],
    catalog: read<CatalogItem[]>(k('catalog')) ?? [],
    jobs: read<Job[]>(k('jobs')) ?? [],
    invoices: read<Invoice[]>(k('invoices')) ?? [],
    equipment: read<Equipment[]>(k('equipment')) ?? [],
    photos: read<Photo[]>(k('photos')) ?? [],
    warranties: read<WarrantyRecord[]>(k('warranties')) ?? [],
    settings: initialCompanySettings(!!m.onboarded, read<Settings>(k('settings')), m.orgSettings),
  })
  state = s
  storeFailed.value = ''
  // A screen that is already open holds the previous state object (it grabbed
  // it from useStore() when it mounted). Bumping this re-mounts the page so it
  // reads the new one instead of editing a detached copy that never syncs.
  storeGen.value++

  migrateWarranties(s)
  // Techs cannot upload a status rewrite. Leave the stored status alone;
  // the invoice screen derives unpaid/partial/paid from the payments.
  if (m.role === 'owner' || m.role === 'admin') settleInvoiceStatus(s)
  settleJobs(s)
  // The company's brand color, now and whenever it syncs from another device.
  stops.push(watch(() => s.settings.brand, applyBrand, { immediate: true }))

  const canManage = m.role === 'owner' || m.role === 'admin'
  // Lists and the sync log go out together. A list written on its own can sit
  // under another tab's newer log, and the next reload uploads records this
  // tab never edited.
  const saveAll = () => {
    if (!writable()) return
    for (const c of COLLECTIONS) {
      if (!writable()) return
      const value = c === 'customers' ? customersForStorage(toRaw(s.customers), s.draftCustomerIds) : toRaw(s[c])
      dset(k(c), JSON.stringify(value))
    }
  }
  const toast = useAppToast()
  sync = new Sync(db, m.orgId, canManage, s, k('sync'), () => {
    const d = defaultPricebook(!!m.onboarded, m.trade)
    s.catalog = d.catalog
    s.templates = d.templates
  }, saveAll, writable, (text) => toast.show(text), (message, sticky, action) => { if (message !== lastNotice || Date.now() - lastNoticeAt > 10_000 || action) { syncNoticeSticky.value = !!sticky; syncNoticeAction.value = action ?? null; syncNotice.value = message }; lastNotice = message; lastNoticeAt = Date.now() }, m.userId, () => { void sendJobFinishedNotifications(db, m.orgId, true) })
  // A copy already on this device, or the company row from sign-in, is this
  // tenant's record. Otherwise the form waits for the settings pull.
  const hadSettings = read<Settings>(k('settings')) !== null || m.orgSettings !== undefined
  sync.status.settingsReady = hadSettings
  bindWrites({
    syncRun: () => sync?.run(),
    persist: () => { sync?.persist(); void flushLocalDb() },
  })
  const syncer = sync
  onLocalDbWrite({ fail: (e) => syncer.storageFailed(e), ok: () => syncer.storageOk() })
  stops.push(watch(() => syncer.status.lastSynced, (at, before) => {
    if (!at || at === before || !writable()) return
    // A sync got through, so the network is back: retry photos that failed.
    void retryFailedPhotos()
    confirmed.value = true
    localStorage.setItem(k('syncedFor'), who)
    // Owners and admins deliver any job-assignment emails now waiting, but
    // only after a sync that uploaded a job, not on ordinary loads and pulls.
    const uploadedJobs = syncer.jobsPushed
    syncer.jobsPushed = false
    if (canManage && uploadedJobs) void sendAssignmentAlerts(db, m.orgId)
    // Quiet-hours holds and failed kicks retry here, at most once per 10
    // minutes on this device. Job upload still kicks immediately (#609).
    if (!uploadedJobs) void retryJobFinishedNotifications(db, m.orgId)
  }))

  for (const c of COLLECTIONS) {
    let t: ReturnType<typeof setTimeout> | undefined
    const save = () => {
      if (t) saveTimers.delete(t)
      pendingSave()
    }
    stops.push(watch(() => s[c], () => {
      sync?.changed()
      if (!writable()) {
        if (deferInput()) noteDeferredSave()
        return
      }
      clearTimeout(t)
      t = setTimeout(save, 250)
      saveTimers.add(t)
    }, { deep: true, immediate: true }))
  }
  // A signature or payment can land in storage as the lock moves (Present
  // taken over in the other tab). Fold it into this copy, then upload.
  const onStorage = (e: StorageEvent) => {
    if (!writable() || !e.newValue || (e.key !== k('quotes') && e.key !== k('invoices'))) return
    let theirs: Array<{ id: string }>
    try { theirs = JSON.parse(e.newValue) } catch { return }
    let took = false
    for (const x of theirs) {
      if (e.key === k('quotes')) {
        const mine = s.quotes.find((q) => q.id === x.id)
        const before = !!mine?.approval
        if (mine) takeApproval(mine, x as Quote)
        took ||= !!mine?.approval && !before
      } else {
        const mine = s.invoices.find((i) => i.id === x.id)
        const before = !!mine?.payment
        if (mine) takePayment(mine, x as Invoice)
        took ||= !!mine?.payment && !before
      }
    }
    if (took) { settleJobs(s); storageSync() }
  }
  addEventListener('storage', onStorage)
  stops.push(() => removeEventListener('storage', onStorage))
  // Background and close still save, and only from the tab that holds the lock.
  // After that flush the tab is suspect until resume proves it still holds the lock.
  const onVis = () => {
    if (document.visibilityState === 'hidden') { background(); return }
    void resumeAfterShow()
  }
  const onPageHide = (e: PageTransitionEvent) => {
    if (!holding) { markSuspect(); return }
    // bfcache keeps this JavaScript and, on some engines, the lock. Hand the
    // lock off so a paused tab can take it. A normal close or iOS background
    // just saves, then stays suspect so a stolen lock cannot write on wake.
    if (e.persisted) {
      background()
      bumpHideGen()
      void handoffTab()
      return
    }
    background()
  }
  const onFreeze = () => {
    bumpHideGen()
    if (holding) void handoffTab()
  }
  addEventListener('pagehide', onPageHide)
  document.addEventListener('visibilitychange', onVis)
  document.addEventListener('freeze', onFreeze)
  stops.push(() => {
    removeEventListener('pagehide', onPageHide)
    document.removeEventListener('visibilitychange', onVis)
    document.removeEventListener('freeze', onFreeze)
  })

  // Pull other devices' changes every minute while this tab is visible.
  // Coming back online is the sync engine's own listener (noteOnline): it
  // drops the grown retry wait and probes immediately. A hidden tab is
  // suspect, so that probe does not upload until the tab is on screen again
  // and resumeAfterShow clears suspect. run() refuses while the gate is shut.
  const kick = () => {
    if (document.visibilityState === 'hidden') return
    sync?.run()
  }
  const onOffline = () => { sync?.noteOffline() }
  addEventListener('offline', onOffline)
  const every = setInterval(kick, 60_000)
  stops.push(() => {
    removeEventListener('offline', onOffline)
    clearInterval(every)
  })
  // Quotes written before Customers existed (or on a device that hasn't seen
  // the customer yet) get linked to a saved customer. Runs after every sync.
  const link = () => {
    if (!holding || !state) return
    linkUnsavedCustomers(s)
    if (canManage) settleInvoiceStatus(s)
    settleJobs(s)
    repairJobCustomers(s, (details) => {
      const c: SavedCustomer = { id: uid(), notes: '', createdAt: new Date().toISOString(), ...details }
      s.customers.unshift(c)
      return c
    }, { writeDownstream: canManage })
    reconcileWarranties(s)
  }
  stops.push(watch(() => sync?.status.lastSynced, link))
  sync.run().then(link)

  if (gen !== generation) { detach(false); return }
  // Adopt photo files already in Storage whose row never synced, then pump.
  void startPhotoSync(db, m.orgId)
  // The screen mounts only after state exists, so useStore() doesn't throw.
  otherTab.value = false

  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.()
}

/**
 * Call right before a sign-in that can swap the session (verifyOtp). From the
 * moment the new session lands, anything A's sync or photo upload sends goes
 * out under B's token. Save A's copy under A's key, then stop both. If the
 * sign-in fails, call resumeAfterFailedSignIn.
 */
export function suspendForSignIn() {
  // Set even with no store open: a store can still be starting (claiming the
  // tab) or start from a refresh before the new session lands.
  signingIn = true
  // Cancel an init that is still running: its claim must not start a store.
  generation++
  inflight = null
  inflightKey = ''
  if (state && holding) { sync?.persist(); void flushLocalDb() }
  detach(false)
  releaseTabLock()
}

/** The new session is in place; the page is about to call initStore for them. Lets stores start again. */
export function endSignIn() {
  signingIn = false
}

/** The sign-in did not happen: the person is still who they were. Start their store again. */
export function resumeAfterFailedSignIn() {
  signingIn = false
  const m = lastMembership
  if (!m || state) return
  releaseTabLock()
  void initStore(m)
}

function detach(wipe: boolean) {
  hold(false)
  setWriteStopped(true)
  clearSaveTimers()
  stopPhotoSync()
  stops.splice(0).forEach((f) => f())
  sync?.stop()
  if (wipe && state) {
    for (const collection of ['quotes', 'customers', 'templates', 'catalog', 'jobs', 'invoices', 'equipment', 'photos', 'warranties'] as const) state[collection].splice(0)
    for (const id of Object.keys(state.activity)) delete state.activity[id]
  }
  if (wipe && currentOrg && currentUser) {
    // Only this person's data. Someone else's parked outbox on this browser stays.
    const prefix = `qm.${currentOrg}.${currentUser}.`
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(prefix)) doomed.push(key)
    }
    for (const key of doomed) localStorage.removeItem(key)
    void dwipe(currentOrg, currentUser)
  }
  onLocalDbWrite(null)
  deactivateLocalDb()
  state = null
  sync = null
  applyBrand(null)
}

/**
 * Write any debounced collection edits for the open company, then wait until
 * IndexedDB has them. Call this before closing or switching the store.
 */
export async function flushPendingSaves() {
  if (!state || !holding) return
  sync?.persist()
  await flushLocalDb()
}

/**
 * After Use here takes the lock, start the store if a previous takeover held
 * the lock but left the pause screen up. Safe to call when already running.
 */
export function resumePausedStore() {
  const m = lastMembership
  if (!m || !holdsTabLock()) return
  if (state && holding) {
    otherTab.value = false
    return
  }
  begin(m, useSupabaseClient(), generation)
}

/** Stop syncing (sign-out). With wipe, removes this company's data from the device. A paused tab never wipes: the holder owns what's stored. */
export function closeStore(wipe = false) {
  signingIn = false
  generation++
  inflight = null
  inflightKey = ''
  detach(wipe && holding)
  // Org caches (team list, recent picks, …) are not under the per-person
  // prefix detach() clears. Only a wipe — a real sign-out — drops them.
  if (wipe) clearLocalOrgCaches()
  releaseTabLock()
  otherTab.value = false
  storeFailed.value = ''
  currentOrg = ''
  currentUser = ''
  currentRole = ''
  goneCustomers.clear()
  lastMembership = null
}

/**
 * Save the customer on a quote: link it to a matching saved customer, or
 * create one. Keeps the saved customer's details up to date with the quote.
 * The new customer's id is derived from the quote id, so two devices doing
 * this for the same quote before syncing end up with one customer, not two.
 */
function saveCustomerOf(s: State, q: Quote, update = true): SavedCustomer | undefined {
  if (!hasCustomerDetails(q.customer)) return
  const details = pickDetails(q.customer)
  let c: SavedCustomer | undefined
  if (q.customerId) {
    c = s.customers.find((x) => x.id === q.customerId)
    // A kept historical quote can still point at an intentionally deleted
    // customer. Never recreate that customer merely because the quote opened.
    if (!c) return
  } else {
    c = findCustomer(s.customers, details)
    if (!c) {
      c = { id: `c_${q.id}`, ...details, notes: '', createdAt: q.createdAt || new Date().toISOString() }
      if (!s.customers.some((x) => x.id === c!.id)) s.customers.unshift(c)
      else c = s.customers.find((x) => x.id === c!.id)!
    }
    q.customerId = c.id
  }
  if (!update) return c
  // A customer this quote created ("c_<quote id>") follows the quote as it's
  // typed ("Jo" → "John Smith"). Anyone else (picked from the list, or matched
  // by phone/email) only gets blanks filled: a quote never rewrites a saved
  // customer's name or number. Edit those on the customer's page.
  const ownedByThisQuote = c.id === `c_${q.id}`
  for (const f of ['name', 'phone', 'email', 'address'] as const) {
    if (details[f] && c[f] !== details[f] && (ownedByThisQuote || !c[f])) c[f] = details[f]
  }
  return c
}

/**
 * Link quotes that have customer details but no saved customer. Only links or
 * creates; never overwrites a saved customer's details with an old quote's.
 * Quotes already pointing at a customer are left alone (that customer may
 * simply not have synced to this device yet).
 */
export function linkUnsavedCustomers(s: State) {
  for (const q of s.quotes) {
    // A stored quote can be incomplete (no customer object). Skip it.
    if (!q || q.id === openQuoteId) continue
    if (!q.customerId && hasCustomerDetails(q.customer)) saveCustomerOf(s, q, false)
  }
}

/**
 * A job's invoice was paid on another device, but that device's copy of the
 * job hadn't uploaded (or was overwritten): the invoice is the source of truth.
 */
/** Persist the payment-derived status, including $0 invoices that have nothing due. */
function settleInvoiceStatus(s: State) {
  for (const inv of s.invoices) {
    const next = statusOf(inv)
    if (inv.status === next) continue
    // The server stores a $0 invoice with no payment as unpaid
    // (normalize_invoice_payments). Rewriting that to Paid dirties the row,
    // the next upload is forced back to unpaid, and sync never settles.
    // A new $0 invoice is already created as Paid; leave a stored unpaid one.
    if (next === 'paid' && inv.status === 'unpaid' && paidTotal(inv) <= 0) continue
    inv.status = next
    inv.updatedAt = new Date().toISOString()
  }
}

function settleJobs(s: State) {
  for (const j of s.jobs) {
    if (!j.invoiceId) continue
    const inv = s.invoices.find((i) => i.id === j.invoiceId)
    if (inv && statusOf(inv) === 'paid' && j.status !== 'paid') j.status = 'paid'
    else if (inv && statusOf(inv) !== 'paid' && (j.status === 'scheduled' || j.status === 'in_progress' || j.status === 'completed' || j.status === 'paid')) j.status = 'invoiced'
  }
}

/**
 * Generate a completed job's warranty record (utils/warranty.ts does the
 * work; this owns the state change). Idempotent: a job that already has a
 * record — even a voided one — is never regenerated, so voiding sticks.
 * Never stamps the job: completion dates are written by the completion
 * paths (ensureWarrantiesForJob) and the one-time backfill plan, not by
 * a pass that runs after every sync.
 */
function generateForJob(s: State, j: Job): WarrantyRecord | undefined {
  const quote = j.quoteId ? s.quotes.find((q) => q.id === j.quoteId) : undefined
  const res = ensureWarrantyRecord(s.warranties, j, quote, s.catalog, new Date().toISOString(), sync?.refusedWarrantyIds(), s.settings.timeZone)
  if (res.created) s.warranties = res.records
  return res.record
}

/**
 * Jobs completed before the register existed, or completed on another
 * device, get their record here. Runs alongside the other load-time
 * fixups, after every sync — the plan is pure and one-time, so repeat
 * runs write nothing (no re-stamped jobs, no re-upload churn).
 */
function reconcileWarranties(s: State) {
  reconcileWarrantyState(s, new Date().toISOString(), sync?.refusedWarrantyIds())
}

/** One-time cleanup for data made before options had a warranty field. */
function migrateWarranties(s: State) {
  // Stored data can be older or hand-made: a template or draft quote with no
  // options, or an option with no features, must be skipped, not crash start-up.
  const editable = [...s.templates.flatMap((t) => (Array.isArray(t?.options) ? t.options : [])), ...s.quotes.filter((q) => q?.status === 'draft').flatMap((q) => (Array.isArray(q.options) ? q.options : []))]
  for (const o of editable) {
    if (!o || o.warranty !== undefined || !Array.isArray(o.features)) continue
    // Only touch options that really have a warranty line to move. Setting
    // warranty = '' on the rest marked them as edited here, so an out-of-date
    // device re-uploaded its old copy over newer templates from the server.
    const i = o.features.findIndex((f) => /\bwarrant/i.test(f))
    if (i >= 0) o.warranty = o.features.splice(i, 1)[0]
  }
}

const addOnFromCatalog = (c: CatalogItem, variantId?: string): AddOn => {
  const { name, description, price, cost, catalogId, variantId: v, warrantyMonths } = lineFromCatalog(c, variantId)
  return { id: uid(), name, description, price, cost, selected: false, catalogId, variantId: v, ...(warrantyMonths !== undefined ? { warrantyMonths } : {}) }
}

export function useStore() {
  if (!state || !sync) throw new Error('useStore() called before sign-in')
  const s = state
  const syncer = sync

  const defaultEquipmentId = (customerId?: string) => {
    if (!customerId) return undefined
    const equipment = s.equipment.filter((e) => e.customerId === customerId)
    return equipment.length === 1 ? equipment[0]!.id : undefined
  }

  function newQuote(templateId?: string, customerId?: string): Quote {
    const tpl = s.templates.find((t) => t.id === templateId)
    const cust = customerId ? s.customers.find((c) => c.id === customerId) : undefined
    const now = new Date().toISOString()
    const autoTitle = tpl?.name ?? (lastMembership?.trade === 'other' ? 'Service' : 'Garage Door Service')
    const q: Quote = {
      id: uid(),
      // A proposal; the server keeps it if free, otherwise assigns the next one.
      number: s.settings.nextNumber++,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      customer: cust ? pickDetails(cust) : { name: '', phone: '', email: '', address: '' },
      customerId: cust?.id,
      equipmentId: defaultEquipmentId(cust?.id),
      title: cust?.name.trim() ? customerQuoteTitle(cust.name) : autoTitle,
      autoTitle,
      note: '',
      options: tpl ? listedOptions<QuoteOption>(tpl.options).map(cloneOption) : [],
      addOns: tpl
        ? tpl.addOnIds.map((id) => s.catalog.find((c) => c.id === id)).filter(Boolean).map((c) => addOnFromCatalog(c!))
        : [],
      // #25: new quotes hide per-line prices. A saved quote keeps its own value.
      showItems: false,
    }
    s.quotes.unshift(q)
    return q
  }

  // ---------------------------------------------------------- customers
  function newCustomer(details: Partial<Customer> = {}, draft = false): SavedCustomer {
    const c: SavedCustomer = { id: uid(), name: '', phone: '', email: '', address: '', notes: '', createdAt: new Date().toISOString(), ...details }
    s.customers.unshift(c)
    if (draft && !s.draftCustomerIds.includes(c.id)) s.draftCustomerIds.push(c.id)
    return c
  }
  function isUnsavedCustomer(id: string) {
    return isDraftCustomer(id, s.draftCustomerIds)
  }
  /** Keep a "+ Customer" draft: it can persist and upload from here. */
  function commitCustomerDraft(id: string) {
    const i = s.draftCustomerIds.indexOf(id)
    if (i >= 0) s.draftCustomerIds.splice(i, 1)
  }
  /** Drop a "+ Customer" draft. It was never saved, so this is not a delete. */
  function discardCustomerDraft(id: string) {
    if (!isDraftCustomer(id, s.draftCustomerIds)) return
    const i = s.draftCustomerIds.indexOf(id)
    if (i >= 0) s.draftCustomerIds.splice(i, 1)
    const ci = s.customers.findIndex((c) => c.id === id)
    if (ci >= 0) s.customers.splice(ci, 1)
    for (const photo of [...s.photos.filter((p) => p.customerId === id)]) deletePhoto(photo.id)
    for (const item of [...s.equipment.filter((e) => e.customerId === id)]) deleteEquipment(item.id)
  }
  /** Put a saved customer on a quote (copies their details onto it). */
  function useCustomerOnQuote(q: Quote, c: SavedCustomer) {
    q.customerId = c.id
    Object.assign(q.customer, pickDetails(c))
    if (!s.equipment.some((e) => e.id === q.equipmentId && e.customerId === c.id)) {
      q.equipmentId = defaultEquipmentId(c.id)
    }
  }
  /** Quote typed a new customer? Save or link them. */
  function saveQuoteCustomer(q: Quote) {
    return saveCustomerOf(s, q)
  }
  /** Soft delete without orphaning jobs; quote snapshots keep the history. */
  function deleteCustomer(id: string) {
    if (currentRole === 'tech') return () => {}
    const i = s.customers.findIndex((c) => c.id === id)
    if (i < 0) return () => {}
    const [removed] = s.customers.splice(i, 1)
    goneCustomers.set(id, removed!)
    rememberDeletedCustomer(currentOrg, id)
    // Keep the customer id on jobs, invoices, and warranties. Clearing it made
    // repairJobCustomers create a second customer from the copied name and email
    // while the original stayed in Recently deleted. Quotes already keep the id
    // for the same reason. The customer page shows not-found until restore.
    const equipmentUndos = s.equipment.filter((item) => item.customerId === id).map((item) => deleteEquipment(item.id))
    return () => {
      goneCustomers.delete(id)
      forgetDeletedCustomer(currentOrg, id)
      if (!s.customers.some((c) => c.id === id)) s.customers.splice(Math.min(i, s.customers.length), 0, removed!)
      for (const undo of equipmentUndos.reverse()) undo()
    }
  }
  function deletedCustomer(id: string) {
    const local = goneCustomers.get(id)
    if (local) return local
    if (currentOrg && readDeletedCustomers(currentOrg).includes(id)) {
      return { id, name: '', phone: '', email: '', address: '', notes: '', createdAt: '' }
    }
    return undefined
  }

  /**
   * Remove a quote from the app. In the database it's only marked deleted, so
   * it can be restored from Recently deleted. Returns an undo function.
   */
  function deleteQuote(id: string) {
    const i = s.quotes.findIndex((q) => q.id === id)
    if (i < 0) return () => {}
    const [removed] = s.quotes.splice(i, 1)
    return () => {
      if (!s.quotes.some((q) => q.id === id)) s.quotes.splice(Math.min(i, s.quotes.length), 0, removed!)
    }
  }

  function duplicateQuote(id: string) {
    const src = s.quotes.find((q) => q.id === id)
    if (!src) return
    const now = new Date().toISOString()
    const q: Quote = {
      ...structuredClone(toRaw(src)),
      id: uid(),
      number: s.settings.nextNumber++,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      approval: undefined,
      options: src.options.map(cloneOption),
    }
    s.quotes.unshift(q)
    return q
  }

  /**
   * Turn a quote's options into a reusable template. Extras are matched back
   * to pricebook items by name, since templates store pricebook ids.
   */
  function saveAsTemplate(q: Quote, name: string): Template {
    const t: Template = {
      id: uid(),
      name,
      category: 'Custom',
      options: q.options.map(cloneOption),
      addOnIds: q.addOns
        .map((a) => s.catalog.find((c) => c.name === a.name)?.id)
        .filter((x): x is string => !!x),
    }
    s.templates.push(t)
    return t
  }

  /** Options in templates and draft quotes that use this pricebook item. */
  function usesOf(c: CatalogItem) {
    const hit = (o: QuoteOption) => Array.isArray(o.items) && o.items.some((li) => linksTo(li, c))
    const options = (list: unknown) => listedOptions<QuoteOption>(list)
    return {
      templates: s.templates.filter((t) => options(t.options).some(hit)),
      drafts: s.quotes.filter((q) => isPushableQuote(q) && options(q.options).some(hit)),
    }
  }

  /**
   * Push a pricebook item's current details into every template and open
   * draft that uses it. Sent, approved, and signed quotes are left alone.
   * A hand-set line keeps its price unless its key is in `overwrite`, and still
   * takes the other catalog fields. A line with no price is left as it is.
   * With dryRun, nothing is written.
   */
  function syncCatalogItem(c: CatalogItem, dryRun = false, opts?: { previous?: CatalogItem, overwrite?: ReadonlySet<string> }) {
    const { changed, lines, handSet } = applyCatalogPush({
      next: c,
      previous: opts?.previous,
      quotes: s.quotes,
      templates: s.templates,
      overwrite: opts?.overwrite,
      dryRun,
    })
    const { templates, drafts } = usesOf(c)
    return { changed, lines, templates: templates.length, drafts: drafts.length, handSet }
  }

  // ---------------------------------------------------------- jobs
  /** An empty job (not added yet: the form adds it when you tap Create). */
  function blankJob(): Job {
    const now = new Date().toISOString()
    return {
      id: uid(), createdAt: now, updatedAt: now, status: 'scheduled',
      customer: { name: '', phone: '', email: '', address: '' }, serviceAddress: '',
      description: '', notes: '', items: [], scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '', assigneeIds: [], assigneeNames: [],
    }
  }
  /**
   * Which option of a quote a job is for: the signed one, the only one, or
   * (approved by phone/in person without signing) the one you pick.
   * undefined = you need to pick.
   */
  function quoteOptionFor(q: Quote): string | undefined {
    if (q.approval) return q.approval.optionId
    if (q.options.length === 1) return q.options[0]!.id
    return undefined
  }
  /** Line items and description a job gets from a quote's option (plus the extras they chose). */
  function fromQuoteOption(q: Quote, optionId: string) {
    const opt = q.options.find((o) => o.id === optionId)
    const extras = q.approval ? q.addOns.filter((x) => q.approval!.addOnIds.includes(x.id)) : q.addOns.filter((x) => x.selected)
    const items: LineItem[] = [
      ...(opt?.items ?? []).map((i) => ({ ...structuredClone(toRaw(i)), id: uid() })),
      ...extras.map((x) => ({ id: uid(), name: x.name, description: x.description, qty: 1, price: x.price, cost: x.cost, ...(x.warrantyMonths !== undefined ? { warrantyMonths: x.warrantyMonths } : {}) })),
    ]
    const description = [q.title, opt && [opt.tier, opt.name].filter(Boolean).join(' · ')].filter(Boolean).join(': ')
    return { items, description }
  }
  /** The job an approved quote turns into: its customer, address, chosen option and extras. */
  function jobFromQuote(q: Quote, optionId = quoteOptionFor(q)): Job {
    if (!optionId) throw new Error('Pick which option they chose')
    return {
      ...blankJob(),
      customer: pickDetails(q.customer), customerId: q.customerId, serviceAddress: q.customer.address,
      ...fromQuoteOption(q, optionId), quoteId: q.id, equipmentId: q.equipmentId,
    }
  }
  /** A signed approval creates one unscheduled job, locally and offline. */
  function ensureJobForApproval(q: Quote): Job | undefined {
    if (!q.approval) return
    const active = s.jobs.find((j) => j.quoteId === q.id && j.status !== 'cancelled')
    if (active) return active
    const job = jobFromQuote(q, q.approval.optionId)
    job.id = `j_${q.id}`
    job.scheduledDate = ''
    job.arrivalWindow = ''
    const cancelled = s.jobs.findIndex((j) => j.id === job.id)
    if (cancelled >= 0) {
      s.jobs.splice(cancelled, 1, job)
      return job
    }
    return addJob(job)
  }
  /**
   * Owner/admin override: the customer said yes (at the door, on the phone)
   * without signing. Records who marked it and creates the job exactly like a
   * signed approval. The ticked extras are the ones they agreed to.
   */
  function markApproved(q: Quote, optionId: string, by: { userId: string, name: string }): Job | undefined {
    if (q.approval) return ensureJobForApproval(q)
    const opt = q.options.find((o) => o.id === optionId)
    if (!opt) throw new Error('Pick which option they chose')
    const extras = q.addOns.filter((a) => a.selected)
    const now = new Date().toISOString()
    q.approval = {
      optionId,
      addOnIds: extras.map((a) => a.id),
      total: optionTotal(opt) + extras.reduce((t, a) => t + a.price, 0),
      signedName: q.customer.name.trim(),
      at: now,
      via: 'owner',
      showItems: q.showItems === true && !hasDiscount(q.options),
      markedBy: by.name,
      markedById: by.userId,
    }
    q.status = 'approved'
    q.declinedAt = null
    q.updatedAt = now
    return ensureJobForApproval(q)
  }
  /** Quotes a job can be made from: signed or explicitly approved. */
  const jobableQuotes = () => s.quotes.filter((q) => q.approval || q.status === 'approved')
    .sort((a, b) => Number(!!b.approval || b.status === 'approved') - Number(!!a.approval || a.status === 'approved') || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
  const jobForQuote = (quoteId: string) => s.jobs.find((j) => j.quoteId === quoteId && j.status !== 'cancelled')
  /** Add a job made in the form. Saves (or links) its customer too. */
  function addJob(j: Job) {
    const existing = s.jobs.find((job) => job.id === j.id)
    if (existing) return existing
    prepareJobCustomer(j, s.customers, (details) => newCustomer(details))
    s.jobs.unshift(j)
    return s.jobs[0]!
  }
  /** Make the invoice for a job (once). Marks the job Invoiced. */
  function invoiceJob(job: Job): Invoice {
    const j = s.jobs.find(candidate => candidate.id === job.id)
    if (!j?.id) throw new Error('Save the job before invoicing it.')
    const existing = j.invoiceId ? s.invoices.find((i) => i.id === j.invoiceId) : undefined
    if (existing) {
      requireJobCustomer(j, s.customers, (details) => newCustomer(details))
      propagateJobCustomer(s, j, j.customerId)
      ensureWarrantiesForJob(j)
      return existing
    }
    // Check the customer first so a nameless job still hears that message.
    // Do not create or link a saved customer until the job can actually invoice.
    if (!jobHasCustomer(j)) throw new Error(JOB_CUSTOMER_REQUIRED)
    // Existing invoices keep syncing. A new invoice needs a line item so an
    // empty job cannot take an invoice number and close as Paid at $0.
    if (!jobHasLineItems(j)) throw new Error(JOB_LINE_ITEMS_REQUIRED)
    requireJobCustomer(j, s.customers, (details) => newCustomer(details))
    const now = new Date().toISOString()
    // Quick bill's invoice date is the day the work was done, not the moment
    // the invoice was typed. Other invoices keep the creation time.
    const createdAt = j.source === 'quick-bill' && j.completedAt ? j.completedAt : now
    const items = j.items.map((i) => ({ ...structuredClone(toRaw(i)), id: uid() }))
    const inv: Invoice = {
      id: uid(), number: s.settings.nextInvoiceNumber++, createdAt, updatedAt: now, status: 'unpaid',
      jobId: j.id, quoteId: j.quoteId, equipmentId: j.equipmentId, customer: { ...toRaw(j.customer) }, customerId: j.customerId,
      serviceAddress: j.serviceAddress, description: j.description, items,
      total: Math.round(itemsTotal(items) * 100) / 100,
      payments: [],
    }
    inv.status = statusOf(inv)
    s.invoices.unshift(inv)
    j.invoiceId = inv.id
    j.status = inv.status === 'paid' ? 'paid' : 'invoiced'
    j.updatedAt = now
    ensureWarrantiesForJob(j)
    return s.invoices[0]!
  }
  // ---------------------------------------------------------- warranties
  /**
   * A job reached completed work: stamp when, and generate its warranty
   * record. Safe to call on every completion path — generation is
   * idempotent and a job that installed nothing warrantable gets no record.
   */
  function ensureWarrantiesForJob(j: Job): WarrantyRecord | undefined {
    requireJobCustomer(j, s.customers, (details) => newCustomer(details))
    if (!j.completedAt) j.completedAt = new Date().toISOString()
    return generateForJob(s, j)
  }
  /** After a job edit: keep the saved customer linked and copy it onto the invoice and warranty. */
  function syncJobCustomer(job: Job, previousCustomerId?: string) {
    const j = s.jobs.find((candidate) => candidate.id === job.id) ?? job
    prepareJobCustomer(j, s.customers, (details) => newCustomer(details))
    if (canManageRole()) propagateJobCustomer(s, j, previousCustomerId)
    if (jobHasCustomer(j) && (j.status === 'completed' || j.status === 'invoiced' || j.status === 'paid')) {
      generateForJob(s, j)
    }
    return j
  }
  function canManageRole() {
    return lastMembership?.role === 'owner' || lastMembership?.role === 'admin'
  }
  /** Insert or replace a warranty record (manual create, backfill, office edits). */
  function saveWarrantyRecord(rec: WarrantyRecord): WarrantyRecord {
    rec.updatedAt = new Date().toISOString()
    const i = s.warranties.findIndex((r) => r.id === rec.id)
    if (i >= 0) s.warranties.splice(i, 1, rec)
    else s.warranties.unshift(rec)
    return rec
  }
  function addWarrantyClaim(rec: WarrantyRecord, claim: WarrantyClaim): WarrantyClaim {
    rec.claims.push(claim)
    rec.updatedAt = new Date().toISOString()
    return claim
  }
  /** Void a record (office only in the UI): coverage denied, history kept. */
  function voidWarranty(rec: WarrantyRecord, reason: string) {
    rec.voidedAt = new Date().toISOString()
    rec.voidReason = reason
    rec.updatedAt = rec.voidedAt
  }
  /**
   * Hand a record to a new homeowner when the house sells. Only offered in
   * the UI when the company policy setting allows transfers; the service
   * address stays — the door didn't move.
   */
  function transferWarranty(rec: WarrantyRecord, c: SavedCustomer) {
    const note = `Transferred from ${rec.customer.name || 'the original buyer'} on ${dayKey()}`
    rec.customerId = c.id
    rec.customer = pickDetails(c)
    rec.notes = [rec.notes, note].filter(Boolean).join('\n')
    rec.updatedAt = new Date().toISOString()
  }
  // ---------------------------------------------------------- equipment
  const equipmentFor = (customerId: string) => s.equipment.filter((e) => e.customerId === customerId)
  function saveEquipment(e: Equipment) {
    e.updatedAt = new Date().toISOString()
    const i = s.equipment.findIndex((x) => x.id === e.id)
    if (i >= 0) s.equipment.splice(i, 1, e)
    else s.equipment.unshift(e)
    return e
  }
  /** Soft delete; jobs/quotes/invoices keep their history but lose the link. */
  function deleteEquipment(id: string) {
    const i = s.equipment.findIndex((e) => e.id === id)
    if (i < 0) return () => {}
    const [removed] = s.equipment.splice(i, 1)
    const linked = [
      ...s.jobs.filter((j) => j.equipmentId === id).map((j) => ({ o: j as { equipmentId?: string }, k: 'equipmentId' as const })),
      ...s.quotes.filter((q) => q.equipmentId === id).map((q) => ({ o: q as { equipmentId?: string }, k: 'equipmentId' as const })),
      ...s.invoices.filter((v) => v.equipmentId === id).map((v) => ({ o: v as { equipmentId?: string }, k: 'equipmentId' as const })),
    ]
    for (const { o } of linked) o.equipmentId = undefined
    return () => {
      if (!s.equipment.some((e) => e.id === id)) s.equipment.splice(Math.min(i, s.equipment.length), 0, removed!)
      for (const { o } of linked) o.equipmentId = id
    }
  }
  // ---------------------------------------------------------- photo metadata
  function addPhoto(p: Photo) {
    if (!s.photos.some((x) => x.id === p.id)) s.photos.unshift(p)
  }
  function deletePhoto(id: string) {
    const i = s.photos.findIndex((p) => p.id === id)
    if (i < 0) return () => {}
    const [removed] = s.photos.splice(i, 1)
    return () => { if (!s.photos.some((p) => p.id === id)) s.photos.splice(Math.min(i, s.photos.length), 0, removed!) }
  }
  /**
   * Remove a job (and its invoice, if it has one). Marked deleted in the
   * database, never erased. Returns undo.
   */
  function deleteJob(id: string) {
    const ji = s.jobs.findIndex((j) => j.id === id)
    if (ji < 0) return () => {}
    // Drop every copy. A double-tap used to leave a second row with the same id,
    // and that leftover uploaded again after the delete.
    const copies = s.jobs.filter((j) => j.id === id)
    const job = copies[0]
    for (let i = s.jobs.length - 1; i >= 0; i--) if (s.jobs[i]!.id === id) s.jobs.splice(i, 1)
    const ii = job!.invoiceId ? s.invoices.findIndex((i) => i.id === job!.invoiceId) : -1
    const [inv] = ii >= 0 ? s.invoices.splice(ii, 1) : []
    return () => {
      if (!s.jobs.some((j) => j.id === id)) s.jobs.splice(Math.min(ji, s.jobs.length), 0, job!)
      if (inv && !s.invoices.some((i) => i.id === inv.id)) s.invoices.splice(Math.min(ii, s.invoices.length), 0, inv)
    }
  }
  /** Remove an invoice made by mistake. Its job goes back to Completed. Returns undo. */
  function deleteInvoice(id: string) {
    const ii = s.invoices.findIndex((i) => i.id === id)
    if (ii < 0) return () => {}
    const [inv] = s.invoices.splice(ii, 1)
    const job = s.jobs.find((j) => j.id === inv!.jobId)
    const before = job && { status: job.status, invoiceId: job.invoiceId }
    if (job) { job.invoiceId = undefined; job.status = 'completed'; job.updatedAt = new Date().toISOString() }
    return () => {
      // A missing job used to skip the whole undo, so the invoice never came back.
      // Only skip when the job is still around and cannot take the invoice again.
      if (job && (!s.jobs.includes(job) || job.invoiceId)) return
      if (!s.invoices.some((i) => i.id === id)) s.invoices.splice(Math.min(ii, s.invoices.length), 0, inv!)
      if (job && before) Object.assign(job, before)
    }
  }
  /**
   * Record one payment (a deposit, part payment, or the rest). Partial
   * payments leave the invoice Part paid and its job Invoiced; the payment
   * that brings the balance to zero marks both Paid.
   */
  function recordPayment(inv: Invoice, method: PaymentMethod, amount: number, by: string, at = new Date().toISOString()) {
    const problem = paymentProblem(inv, amount)
    if (problem) throw new Error(problem)
    const payment = { id: uid(), method, amount: Math.round(amount * 100) / 100, at, by }
    const next = applyPayment(inv, payment)
    Object.assign(inv, { payments: next.payments, status: next.status, payment: next.payment, updatedAt: at })
    const j = s.jobs.find((x) => x.id === inv.jobId)
    if (j) {
      if (next.status === 'paid') j.status = 'paid'
      else if (j.status !== 'cancelled') j.status = 'invoiced'
      j.updatedAt = at
    }
    return payment
  }
  /**
   * Void a mistaken manual payment. The row stays in history. Status, balance,
   * and the job follow the remaining active payments.
   */
  function voidPayment(inv: Invoice, key: string, reason: string, by: string, at = new Date().toISOString()) {
    const problem = voidPaymentProblem(inv, key, reason)
    if (problem) throw new Error(problem)
    const current = paymentsOfSafe(inv).find((p) => paymentKey(p) === key)
    if (current?.voidedAt) return current
    const next = applyVoid(inv, key, reason, by, at)
    Object.assign(inv, { payments: next.payments, status: next.status, payment: next.payment, updatedAt: at })
    if (!next.payment) delete inv.payment
    const j = s.jobs.find((x) => x.id === inv.jobId)
    if (j) {
      if (next.status === 'paid') j.status = 'paid'
      else if (j.status !== 'cancelled') j.status = 'invoiced'
      j.updatedAt = at
    }
    return paymentsOfSafe(inv).find((p) => paymentKey(p) === key)
  }
  function paymentsOfSafe(inv: Invoice) {
    return inv.payments?.length ? inv.payments : inv.payment ? [inv.payment] : []
  }
  /** Ask for a deposit: a fixed dollar amount or a percentage of the total. */
  function setDeposit(inv: Invoice, type: 'amount' | 'percent', value: number) {
    const amount = depositAmountFor(inv.total, type, value)
    if (!(amount > 0)) return removeDeposit(inv)
    inv.deposit = { type, value: Math.max(0, value), amount, requestedAt: new Date().toISOString() }
    inv.updatedAt = inv.deposit.requestedAt
  }
  function removeDeposit(inv: Invoice) {
    delete inv.deposit
    inv.updatedAt = new Date().toISOString()
  }
  /**
   * Persist a deposit set or remove. A failed money write restores the
   * previous deposit so the screen never looks saved when the server
   * rejected it. Offline edits stay local and upload later.
   */
  async function persistInvoiceDeposit(inv: Invoice, previous: ReturnType<typeof cloneDeposit>, previousUpdatedAt: string, action: 'set' | 'remove') {
    const db = useSupabaseClient()
    return persistDepositWrite({
      invoice: inv,
      previous,
      previousUpdatedAt,
      action,
      run: () => syncer.run(),
      status: () => syncer.status,
      stillDirty: () => syncer.hasLocalEdits('invoices', inv),
      refreshSession: async () => {
        const { data, error } = await db.auth.refreshSession()
        return !error && !!data.session
      },
    })
  }
  async function commitSetDeposit(inv: Invoice, type: 'amount' | 'percent', value: number) {
    const previous = cloneDeposit(inv.deposit)
    const previousUpdatedAt = inv.updatedAt
    setDeposit(inv, type, value)
    return persistInvoiceDeposit(inv, previous, previousUpdatedAt, inv.deposit ? 'set' : 'remove')
  }
  async function commitRemoveDeposit(inv: Invoice) {
    const previous = cloneDeposit(inv.deposit)
    const previousUpdatedAt = inv.updatedAt
    removeDeposit(inv)
    return persistInvoiceDeposit(inv, previous, previousUpdatedAt, 'remove')
  }

  function exportAll() {
    return JSON.stringify({ app: 'quote-master', v: 1, exportedAt: new Date().toISOString(), ...toRaw(s) }, null, 2)
  }

  /** Restore a backup. Adds/replaces by id; never removes what's already there. */
  function importAll(json: string) {
    const d = JSON.parse(json)
    if (d.app !== 'quote-master') throw new Error('Not a SquatchFlow backup file')
    const mergeIn = <T extends { id: string }>(list: T[], incoming: T[] = []) => {
      for (const x of incoming) {
        const i = list.findIndex((y) => y.id === x.id)
        if (i >= 0) list.splice(i, 1, x)
        else list.push(x)
      }
    }
    mergeIn(s.quotes, d.quotes)
    mergeIn(s.templates, d.templates)
    mergeIn(s.catalog, d.catalog)
    mergeIn(s.warranties, d.warranties)
    // Assign in place: pages hold a reference to the settings object.
    const { nextNumber: _n, ...rest } = d.settings ?? {}
    Object.assign(s.settings, rest)
  }

  function resetTemplates() {
    const d = defaultPricebook(!!lastMembership?.onboarded, lastMembership?.trade)
    s.catalog = d.catalog
    s.templates = d.templates
  }

  return {
    state: s,
    sync: syncer,
    /** This device's copy is confirmed for the signed-in person and role (see `confirmed`). */
    confirmed: readonly(confirmed),
    newQuote, duplicateQuote, deleteQuote, saveAsTemplate, usesOf, syncCatalogItem,
    newCustomer, isUnsavedCustomer, commitCustomerDraft, discardCustomerDraft, useCustomerOnQuote, saveQuoteCustomer, deleteCustomer, deletedCustomer,
    blankJob, jobFromQuote, ensureJobForApproval, markApproved, jobForQuote, quoteOptionFor, fromQuoteOption, jobableQuotes, addJob, invoiceJob, recordPayment, voidPayment, setDeposit, removeDeposit, commitSetDeposit, commitRemoveDeposit, deleteJob, deleteInvoice,
    ensureWarrantiesForJob, syncJobCustomer, saveWarrantyRecord, addWarrantyClaim, voidWarranty, transferWarranty,
    equipmentFor, saveEquipment, deleteEquipment, addPhoto, deletePhoto,
    exportAll, importAll, resetTemplates, addOnFromCatalog,
  }
}
