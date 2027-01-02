// Offline-first sync between this device and the company's database.
//
// The app always reads and writes its local copy (instant, works with no
// signal). This engine uploads local changes and pulls changes made on other
// devices, in the background.
//
// How changes are detected: for every record we remember a fingerprint of the
// version last confirmed by the server. A record whose fingerprint differs is
// "dirty" and gets uploaded; a remembered id that's gone locally was deleted
// here and is marked deleted in the database (never hard-deleted).
//
// Conflicts (same record edited on two devices before either synced): quotes,
// jobs, invoices and warranties carry a revision the server bumps on every
// change, and an upload names the revision its copy is based on. If someone
// else saved since, the server skips it; this device downloads the newer
// copy, puts its own changes on top (merge3: both sides' changes kept) and
// uploads again. Where both changed the same field, the later edit wins:
// the local field stamp is compared with the server row's updated_at, using
// elapsed time from the merge base so a constant clock offset cancels. Other
// tables: the device that uploads last wins.
//
// First sync of a device: records that exist in the database replace the
// local copy; records only on this device (e.g. quotes made before sign-in)
// are uploaded.

import { reactive, toRaw } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setWriteStopped } from './writeGate'
import type { CatalogItem, Equipment, Invoice, Job, Photo, Quote, QuoteActivity, SavedCustomer, Settings, Template, WarrantyClaim, WarrantyRecord } from './types'
import { warrantyIdForJob } from './warranty'
import { forgetDeletedCustomer, rememberDeletedCustomer } from './customers'
import { keepSavedAssignees, TECH_CREW_LOCKED } from './jobAssignees'
import { isVoided, mergePayments, paidTotal, paymentKey, paymentsOf, statusOf } from './payments'
import { merge3, sameJson } from './merge3'
import { changedFieldPaths, fieldValueKey, preferNewerSameField, readFieldPath, replacedEditNotice, writeFieldPath, type BaseClock, type FieldStamp } from './fieldConflict'
import { NOTIFICATION_SETTING_KEYS, stripNotificationSettings } from '../../shared/utils/customerNotifications'
import { normalizeFinancingApplicationUrl } from './financing'
import { requestOwnerWelcome } from './ownerWelcome'
import { dget, dset, flushLocalDb } from './localDb'

type Table = 'quotes' | 'catalog_items' | 'templates' | 'customers' | 'jobs' | 'invoices' | 'equipment' | 'photos' | 'warranties'
/** Tables whose rows get a number from the server (proposed by the device). */
const numbered = (t: Table) => t === 'quotes' || t === 'invoices'
/** Only owners/admins upload these; everyone uploads quotes and customers. */
const managerOnly = (t: Table) => t === 'catalog_items' || t === 'templates'
type Item = { id: string }
/** Tables with server revisions (see the comment at the top). */
const REV: Table[] = ['quotes', 'jobs', 'invoices', 'warranties']
const hasRev = (t: Table) => REV.includes(t)

export interface SyncState {
  quotes: Quote[]
  /** Views per quote id. Comes from the server only; never uploaded. */
  activity: Record<string, QuoteActivity>
  customers: SavedCustomer[]
  /** Unsaved "+ Customer" drafts. Never uploaded or treated as deletes. */
  draftCustomerIds?: string[]
  catalog: CatalogItem[]
  templates: Template[]
  jobs: Job[]
  invoices: Invoice[]
  equipment: Equipment[]
  photos: Photo[]
  warranties: WarrantyRecord[]
  settings: Settings
}

interface Meta {
  welcomeRetryAt?: number
  first: boolean
  lastPull: Partial<Record<Table, string>>
  synced: Record<Table, Record<string, string>>
  settings: string
  /**
   * Deleted on this device, not yet confirmed deleted by the server. While an
   * id is here, nothing from the server can bring it back.
   */
  tomb?: Partial<Record<Table, string[]>>
  /** The server revision each quote/job/invoice copy here is based on. */
  rev?: Partial<Record<Table, Record<string, number>>>
  /**
   * The server copy (JSON) each quote/job/invoice here is based on: the common
   * starting point when two devices' changes are combined. Kept with the log so
   * it survives an app restart.
   */
  base?: Partial<Record<Table, Record<string, string>>>
  /**
   * Server updated_at and this device's clock when that merge base was accepted.
   * Same-field conflicts compare elapsed time from these two clocks.
   */
  baseClock?: Partial<Record<Table, Record<string, BaseClock>>>
  /** Per-field local edit stamps, keyed by table, record id, and field path. */
  fieldEdits?: Partial<Record<Table, Record<string, Record<string, FieldStamp>>>>
  /** The role this sync log was last used under. */
  role?: 'tech' | 'manager'
  /**
   * Quote and job ids whose unsynced edits were captured while this account was
   * a tech (prices zeroed, costs removed, assignment as the tech saw it). After
   * a switch to owner/admin they must never go up the owner path: that would
   * overwrite the server's prices and assignment. They are never uploaded; the
   * server copy replaces them on the next pull.
   */
  techCaptured?: Partial<Record<'quotes' | 'jobs', string[]>>
  /**
   * Tables whose local copies may still be sanitized tech copies (set on a
   * tech -> owner/admin switch). `push` skips them until a full pull has
   * merged, and an edit made in that window is parked and replaced by the
   * server row, so $0 prices and missing costs can never be uploaded.
   */
  refresh?: Table[]
  /**
   * New warranty ids the server refused (42501). Survives reload. Cleared
   * when that job is edited, or when a pull brings the row back.
   */
  refusedWarranties?: Record<string, { jobUpdatedAt: string, noticed: boolean, gone?: boolean }>
  /**
   * Job ids the server refused for permission (42501). The job is removed from
   * this device, so nothing else remembers it. Counts toward status.refused
   * (the chip, #204) until a pull brings the job back.
   */
  refusedJobs?: Record<string, { at: string }>
  /**
   * Existing warranty ids the server refused (42501) that stayed local and
   * dirty. Counted as refused while still dirty. Cleared when an upload of
   * the id succeeds or a pull brings the row back (#196).
   */
  heldWarranties?: Record<string, true>
  /**
   * Rows the server permanently rejected (a constraint or permission error
   * that retrying cannot fix), keyed `table:id` (#216). The row stays on this
   * device, untouched and recoverable, and is not retried while its content is
   * the rejected version (`fp`). Later tables and rows keep syncing. Counts
   * toward status.refused (the chip) until edited or dismissed.
   */
  refusedRows?: Record<string, { fp: string, at: string, dismissed?: boolean }>
  /**
   * Owner-captured records parked on an owner -> tech switch (#110): unsynced
   * invoices and payments, new job lines, offline reassignments. The full
   * copies are in `<log>.ownerHold`. While held, the tech path never uploads
   * the sanitized job ($0 lines). Handed back on the switch to owner/admin.
   */
  ownerHeld?: { invoices: string[], jobs: string[] }
  /** Held jobs handed back here: an owner edit, never treated as a tech copy. Pruned once synced. */
  ownerRestored?: string[]
}

const PAGE = 1000

/**
 * A server answer that retrying the same row cannot fix: a permission refusal
 * (42501) or a data/constraint error (SQLSTATE class 22 or 23). Network
 * failures, timeouts and 5xx stay retryable.
 */
export function isPermanentRejection(e: { code?: unknown, message?: string } | null | undefined): boolean {
  const c = typeof e?.code === 'string' ? e.code : ''
  if (c === '42501' || c.startsWith('22') || c.startsWith('23')) return true
  // Some gateways return the trigger text without the SQLSTATE.
  return /Add at least one line item before invoicing this job|Add a customer before completing or invoicing this job/.test(e?.message ?? '')
}

const ALL: Table[] = ['quotes', 'customers', 'catalog_items', 'templates', 'jobs', 'invoices', 'equipment', 'photos', 'warranties']
/** Pull/push order: what others refer to goes first. */
const ORDER: Table[] = ['catalog_items', 'templates', 'customers', 'equipment', 'quotes', 'jobs', 'warranties', 'invoices', 'photos']

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'offline' | 'error'
  lastSynced: string | null
  settingsPending?: boolean
  pending: number
  error: string
  /**
   * A follow-up upload is already scheduled. Idle with pending changes and
   * this false means push is holding those records back: the chip must not
   * sit on "N to upload" (#174).
   */
  retrying?: boolean
  /**
   * Company switch: techs may claim unassigned jobs. Missing means off.
   * Read from organizations.tech_claim_enabled. Never written into settings.
   */
  techClaimEnabled?: boolean
  /**
   * True once company settings came from this device or the company record.
   * Until then the settings form stays in a skeleton (#401).
   */
  settingsReady?: boolean
  /**
   * Pending changes the server refused (42501) that are held back and will
   * not upload on their own. Part of `pending`. The chip and Settings say
   * these need attention instead of "uploading" (#196).
   */
  refused?: number
  /**
   * Photos whose upload failed and are waiting to retry. Not part of `pending`
   * (photos are not sync records). Filled in by the chip, not by Sync.
   */
  photosFailed?: number
  /**
   * Rows whose upload kept coming back with no saved copy. Held after a few
   * tries so sync does not rewrite them every few seconds.
   */
  stuck?: number
  /**
   * What the "not saved" count is holding. Settings shows the plain label,
   * with the table, id, op, and reason in smaller text.
   */
  refusedItems?: Array<{ kind: string, id: string, op: string, reason: string, label: string }>
}

/** Settings that belong to this device/person, not the company. */
const DEVICE_ONLY: (keyof Settings)[] = ['showMargins', 'nextNumber', 'nextInvoiceNumber']

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Make `target` equal to `source` while keeping every object and array that
 * still exists the same instance (array items are matched by `id`).
 */
/** Keys whose value differs between two settings snapshots. */
export function changedKeys(before: Partial<Settings>, now: Partial<Settings>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(now)])
  return [...keys].filter((k) => !sameJson((before as Record<string, never>)[k], (now as Record<string, never>)[k]))
}

/** Copy of `o` without the given keys. */
export function withoutKeys<T extends object>(o: T, keys: string[]): Partial<T> {
  const c = { ...o } as Record<string, unknown>
  for (const k of keys) delete c[k]
  return c as Partial<T>
}

/** `now` with the kept keys put back to their `before` values (or removed if absent then). */
export function withoutKept(now: Partial<Settings>, before: Partial<Settings>, kept: string[]): Partial<Settings> {
  const c = { ...now } as Record<string, unknown>
  for (const k of kept) {
    if (k in before) c[k] = (before as Record<string, unknown>)[k]
    else delete c[k]
  }
  return c as Partial<Settings>
}

export function reconcile(target: Record<string, unknown>, source: Record<string, unknown>) {
  for (const k of Object.keys(target)) if (!(k in source)) delete target[k]
  for (const [k, v] of Object.entries(source)) {
    const cur = target[k]
    if (isObj(cur) && isObj(v)) reconcile(cur, v)
    else if (Array.isArray(cur) && Array.isArray(v)) reconcileArray(cur, v)
    else if (cur !== v) target[k] = v
  }
}
/** A claim the server has not seen yet, without the fields a tech may not set. */
function claimTechMayRetry(c: WarrantyClaim): WarrantyClaim {
  const copy: WarrantyClaim = { ...c }
  delete copy.visitJobId
  delete copy.resolution
  delete copy.resolvedAt
  return copy
}

function reconcileArray(target: unknown[], source: unknown[]) {
  const byId = new Map(target.filter((x) => isObj(x) && typeof x.id === 'string').map((x) => [(x as { id: string }).id, x as Record<string, unknown>]))
  const next = source.map((v, i) => {
    const match = isObj(v) && typeof v.id === 'string' ? byId.get(v.id) : isObj(v) && isObj(target[i]) && !('id' in v) ? target[i] as Record<string, unknown> : undefined
    if (match && isObj(v)) { reconcile(match, v); return match }
    return v
  })
  if (next.length !== target.length || next.some((x, i) => x !== target[i])) target.splice(0, target.length, ...next)
}

/** Copy a server-side approval onto a local quote that doesn't have one. */
export function takeApproval(local: Quote, server: Quote) {
  if (!server?.approval || local.approval) return
  local.approval = server.approval
  local.status = server.status
}

/**
 * Merge payments and deposit info from another copy of an invoice (the server,
 * or another tab). Payments never get lost this way. If two offline devices
 * each recorded a payment and together they'd overpay the invoice, the
 * server's list wins: no double-counting.
 */
export function takePayment(local: Invoice, server: Invoice, base?: Invoice) {
  if (!server) return
  const mine = paymentsOf(local)
  const theirs = paymentsOf(server)
  // A payment the office deleted was on the last server copy and is gone now.
  // Keep a payment this device recorded that the base never had.
  const kept = base
    ? mine.filter((p) => {
      const key = paymentKey(p)
      if (theirs.some((s) => paymentKey(s) === key)) return true
      return !paymentsOf(base).some((b) => paymentKey(b) === key)
    })
    : mine
  const both = mergePayments(theirs, kept)
  // Count only the merged list. Spreading `local` would keep a deleted
  // legacy `payment` in the total and can drop a real new payment.
  const over = paidTotal({ total: local.total, payments: both }) > (Number(local.total) || 0) + 0.005
  const merged = over && theirs.length ? theirs : both
  if (JSON.stringify(mine) !== JSON.stringify(merged)) local.payments = merged
  // Payments never disappear, but a deposit can be removed on purpose.
  // sync.run() pulls before it pushes, so copying server.deposit onto a
  // local invoice that just cleared it put the old deposit back, then the
  // following upload wrote that restored copy to the server.
  if (!local.deposit && server.deposit) {
    const localAt = Date.parse(local.updatedAt || '') || 0
    const serverAt = Date.parse(server.updatedAt || '') || 0
    if (localAt < serverAt) local.deposit = server.deposit
  }
  if (server.stripe && !local.stripe) local.stripe = server.stripe
  if (server.stripeDuplicates?.length) {
    const seen = new Set((local.stripeDuplicates ?? []).map((d) => d.sessionId))
    local.stripeDuplicates = [...(local.stripeDuplicates ?? []), ...server.stripeDuplicates.filter((d) => !seen.has(d.sessionId))]
  }
  if (server.declines?.length) {
    const seen = new Set((local.declines ?? []).map((d) => d.at))
    const add = server.declines.filter((d) => !seen.has(d.at))
    if (add.length) local.declines = [...(local.declines ?? []), ...add].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  }
  // Drop a stale legacy payment before status. paymentsOf() would otherwise
  // keep counting a deleted full payment and leave the invoice Paid.
  delete local.payment
  local.status = statusOf({ total: local.total, payments: merged })
  const last = [...merged].reverse().find((p) => !isVoided(p))
  if (local.status === 'paid' && last) {
    local.payment = server.payment && merged.some((p) => paymentKey(p) === paymentKey(server.payment!) && !isVoided(p))
      ? server.payment
      : { ...last, amount: paidTotal({ total: local.total, payments: merged }) }
  }
}

const fp = (s: string) => {
  // FNV-1a, 32-bit: short fingerprint so we don't store every record twice.
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36) + s.length.toString(36)
}

function stripCosts(value: unknown) {
  if (Array.isArray(value)) { for (const item of value) stripCosts(item); return }
  if (!value || typeof value !== 'object') return
  const record = value as Record<string, unknown>
  delete record.cost
  for (const child of Object.values(record)) stripCosts(child)
}

export function sanitizeTechState(s: SyncState) {
  for (const item of [...s.catalog, ...s.templates, ...s.quotes]) stripCosts(item)
  // Techs collect payment, so job charges, invoice ids, and invoices stay.
  // Costs and lifetime customer totals stay hidden.
  for (const job of s.jobs) {
    delete job.partsCost
    for (const item of job.items) delete item.cost
  }
  // Invoice item costs stay off the tech copy. Payment upload goes through
  // tech_record_invoice_payment, which keeps the stored cost on the server.
  for (const inv of s.invoices) stripCosts(inv)
}

/** What the Save button says once the upload attempt has settled. */
export const SAVED_OFFLINE = 'Saved on this device. It uploads when there\'s signal.'
export const SAVED_UPLOADING = 'Saved on this device. Uploading now.'
export function saveNotice(state: string) {
  return state === 'idle' ? 'Saved' : SAVED_OFFLINE
}

/** How long Save waits on the network before saying the edit is on this device. The run is left alone. */
export const SAVE_UI_MS = 2_500

/** True if `done` settled first. False if `ms` passed. `done` is never cancelled. */
export function settledWithin(done: Promise<unknown>, ms = SAVE_UI_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: boolean) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    done.then(() => finish(true), () => finish(true))
    setTimeout(() => finish(false), ms)
  })
}

/** One Save, from the tap to the toast. Milliseconds are from the tap. The e2e test reads this. */
const TRACE_CAP = 50
export function saveMark(step: string) {
  if (typeof window === 'undefined' || typeof performance === 'undefined') return
  const w = window as unknown as { __qmSaveTrace?: { step: string, ms: number }[], __qmSaveT0?: number }
  if (step === 'tap') {
    w.__qmSaveT0 = performance.now()
    w.__qmSaveTrace = []
  }
  // Marks outside a tap (a background sync) are not recorded, so the list
  // cannot grow for the life of an installed app.
  if (w.__qmSaveT0 == null) return
  const trace = (w.__qmSaveTrace ??= [])
  trace.push({ step, ms: Math.round(performance.now() - w.__qmSaveT0) })
  if (trace.length > TRACE_CAP) trace.splice(0, trace.length - TRACE_CAP)
  if (step === 'toast') w.__qmSaveT0 = undefined
}

/** A safety refusal, recorded even when no Save tap is open. Capped like the tap trace. */
function traceAlways(step: string) {
  if (typeof window === 'undefined') return
  const w = window as unknown as { __qmSaveTrace?: { step: string, ms: number }[], __qmSaveT0?: number }
  const t0 = w.__qmSaveT0
  const trace = (w.__qmSaveTrace ??= [])
  trace.push({ step, ms: t0 == null ? 0 : Math.round(performance.now() - t0) })
  if (trace.length > TRACE_CAP) trace.splice(0, trace.length - TRACE_CAP)
}

function splitKey(key: string): [Table, string] {
  const i = key.indexOf(':')
  return [key.slice(0, i) as Table, key.slice(i + 1)]
}

/** First wait after a failed sync, and the wait again after a reconnect. */
const RETRY_BASE_MS = 3_000
/**
 * Longest wait between retries while edits are pending (#184). A minute-long
 * step plus the 20s request timeout left the chip stuck for 45-85s after the
 * network came back without an "online" event. A reconnect does not sit this out.
 */
export const RETRY_MAX_MS = 12_000
/**
 * Cap for server errors (HTTP 5xx, RLS) and stale-revision retries. A degraded
 * server must not get every phone retrying every 12s (#190).
 */
export const RETRY_SERVER_MAX_MS = 60_000
/** Cap for a device that has been truly offline (navigator.onLine false) a while, to save battery and data. */
export const RETRY_LONG_OFFLINE_MAX_MS = 30_000
/** How long truly offline before the probe backs off past RETRY_MAX_MS. */
export const LONG_OFFLINE_AFTER_MS = 3 * 60_000

/**
 * Longest wait for the next retry. Network failures (fetch TypeError, timeout,
 * offline) stay on the short cap so a reconnect is noticed fast; server
 * errors and stale-revision retries use the long one.
 */
export function retryCap(kind: 'network' | 'server', offlineForMs = 0, navigatorOffline = false): number {
  if (kind === 'server') return RETRY_SERVER_MAX_MS
  return navigatorOffline && offlineForMs >= LONG_OFFLINE_AFTER_MS ? RETRY_LONG_OFFLINE_MAX_MS : RETRY_MAX_MS
}

/** True for the errors browsers throw when localStorage is out of room. */
export function isQuotaError(e: unknown): boolean {
  const x = e as { name?: string, code?: number } | null
  return !!x && (x.name === 'QuotaExceededError' || x.name === 'NS_ERROR_DOM_QUOTA_REACHED' || x.code === 22 || x.code === 1014)
}

export class Sync {
  status = reactive<SyncStatus>({ state: 'idle', lastSynced: null, pending: 0, error: '', retrying: false, techClaimEnabled: false, settingsReady: false })
  private meta: Meta
  private running: Promise<void> | null = null
  private again = false
  /** Retries after a skipped (out-of-date) upload, this run. */
  private staleRetries = 0
  /** Stale-revision retries gave up and left records dirty. Retry once the run goes idle. */
  private staleLeftover = false
  /** Consecutive upserts that returned no row, by table:id. */
  private missingUploads = new Map<string, number>()
  /** Rows held after repeated uploads that returned no saved copy, keyed by table:id to the held fingerprint. */
  private stuckRows = new Map<string, string>()
  /** Last invoice copies returned by a tech pull, including rows kept dirty. */
  private pulledInvoices = new Map<string, Invoice>()
  /** Invoice ids this pull returned as deleted. */
  private pulledDeletedInvoices = new Set<string>()
  /** Invoice ids this pull returned as still live. */
  private pullLiveInvoices = new Set<string>()
  /** Sign-out, tab handoff, or the document going away: don't start or finish another push. */
  private stopped = false
  /** Handoff in progress: let the current run finish, but don't start the next one. */
  private pausing = false
  private ac = new AbortController()
  /** True after noteOffline aborts the request, until that run finishes. */
  private offlineAbort = false
  /** Set when a pull or push does not finish, so the next Save can toast without waiting. */
  private fetchFailedAt = 0
  /** When the current run of offline failures began; 0 once a sync succeeds. */
  private offlineSince = 0
  /** Merge bases live in `meta.base`, so they are saved with the log and survive a restart. */
  private bases = {
    get: (key: string) => {
      const [table, id] = splitKey(key)
      return this.meta.base?.[table]?.[id]
    },
    has: (key: string) => this.bases.get(key) !== undefined,
    set: (key: string, json: string) => {
      const [table, id] = splitKey(key)
      this.meta.base ??= {}
      ;(this.meta.base[table] ??= {})[id] = json
    },
    delete: (key: string) => {
      const [table, id] = splitKey(key)
      if (this.meta.base?.[table]) delete this.meta.base[table]![id]
    },
  }
  /** True after a log write failed, so the person is told once. */
  private saveFailed = false
  private dropped: Array<{ name: string, deleted: boolean }> = []
  private timer: ReturnType<typeof setTimeout> | undefined
  /** Warranty ids the server refused during the table being uploaded now. */
  private refusedThisPush = new Set<string>()
  /** When the current run began (ISO). Refused-job marks older than this can be judged by a pull. */
  private loopStartedAt = ''
  /** Existing-record refusals already told to the user, this session. */
  private toldExistingRefusal = new Set<string>()
  private toldJobRefusal = new Set<string>()
  /** Last seen field values, so a stamp is written when the user changes a field, not again on reload. */
  private fieldSnap = new Map<string, string>()

  constructor(
    private db: SupabaseClient,
    private orgId: string,
    private canManage: boolean,
    private s: SyncState,
    private metaKey: string,
    /** Called once when the database turned out to be empty for this company. */
    private seed: () => void,
    /** Write the app's data to storage right now (it's normally debounced). */
    private flush: () => void = () => {},
    /** False once this tab has lost the company lock. */
    private writable: () => boolean = () => true,
    /** A warranty write the server refused. Other uploads still go through. */
    private notice: (text: string) => void = () => {},
    /** Tell the person something happened that they would otherwise not see. */
    private notify: (message: string, sticky?: boolean, action?: { label: string, run: () => void }) => void = () => {},
    /**
     * The person this copy belongs to. When the client's session is someone
     * else's, nothing is pulled or pushed (#210). Empty skips the check.
     */
    private sessionUserId = '',
    private afterJobUpload?: () => void,
  ) {
    this.meta = this.readMeta()
    // A failed park (storage full) leaves the role as 'manager' and the state
    // unsanitized, so the next start tries again and nothing is lost.
    const parked = !(!this.canManage && this.meta.role === 'manager') || this.parkOwnerState()
    if (this.canManage && this.meta.role === 'tech') this.restoreOwnerState()
    if (parked) this.tagCapturedRole()
    if (!this.canManage && parked) {
      sanitizeTechState(this.s)
      // Devices that previously received raw rows must replace them with the
      // sanitized RPC copies even if no server record changed.
      // Invoices too: an earlier pull ran while techs could not read invoices,
      // so the cursor would skip rows that were already on the server.
      for (const table of ['quotes', 'jobs', 'invoices', 'catalog_items', 'templates'] as const) delete this.meta.lastPull[table]
    }
    this.status.lastSynced = localStorage.getItem(metaKey + '.at')
    this.checkIntegrity()
    this.rebuildBases()
    this.snapshotFields()
    for (const table of ALL) this.remember(table)
    // Count before the first probe. Otherwise a reload with unsynced edits
    // reports nothing to upload until that probe finishes, and the chip stays
    // hidden for the whole failing request (#170).
    this.refreshPending()
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this.onOnline)
      this.onlineListening = true
    }
  }

  /**
   * Remember which role the queued edits were made under. Coming back as an
   * owner/admin to a log last used by a tech, every unsynced quote or job is a
   * tech copy (sanitized), so it is tagged and kept off the owner upload path.
   */
  private tagCapturedRole() {
    const was = this.meta.role
    this.meta.role = this.canManage ? 'manager' : 'tech'
    if (!this.canManage || was !== 'tech') return
    // Every copy on this device is a sanitized tech copy ($0 prices, no costs,
    // no invoiceId), including ones nobody edited. Pull everything again so the
    // server rows replace them before any owner edit can upload one.
    const stale = ['quotes', 'jobs', 'catalog_items', 'templates', 'invoices', 'warranties'] as const
    for (const table of stale) delete this.meta.lastPull[table]
    // Saved with the log: until the full pull has merged, `push` skips these.
    this.meta.refresh = [...new Set([...(this.meta.refresh ?? []), ...stale])]
    for (const table of ['quotes', 'jobs'] as const) {
      const tagged = (this.meta.techCaptured ??= {})[table] ??= []
      for (const x of this.list(table) as Item[]) {
        // Records the tech created here have no server row to overwrite: they
        // upload through the owner path like any new record.
        const known = this.meta.synced[table][x.id] !== undefined || this.meta.rev?.[table]?.[x.id] !== undefined
        if (known && this.meta.synced[table][x.id] !== this.fpOf(x) && !tagged.includes(x.id) && !(table === 'jobs' && this.meta.ownerRestored?.includes(x.id))) tagged.push(x.id)
      }
    }
  }

  /**
   * Owner/admin -> tech (#110). Sanitizing wipes invoices and zeroes job
   * prices, which would lose unsynced invoices and payments and upload $0
   * lines. First park every unsynced owner record in full (`<log>.ownerHold`,
   * uncapped, not the 50-entry parked list) and hold the job from uploading.
   * The switch back to owner/admin hands them back. Callable on the old
   * (manager) instance, before the state is sanitized.
   */
  parkOwnerState(): boolean {
    if (this.canManage === false && this.meta.role !== 'manager') return true
    const held = (this.meta.ownerHeld ??= { invoices: [], jobs: [] })
    const key = this.metaKey + '.ownerHold'
    let hold: { invoices: Item[], jobs: Item[] } = { invoices: [], jobs: [] }
    try { hold = { ...hold, ...JSON.parse(localStorage.getItem(key) || '{}') } } catch { /* unreadable: start a new hold */ }
    const unsynced = (table: 'invoices' | 'jobs') => (this.list(table) as Item[])
      .filter((x) => this.meta.synced[table][x.id] !== this.fpOf(x) && !held[table].includes(x.id))
    const inv = unsynced('invoices')
    const jobs = unsynced('jobs')
    for (const [table, items] of [['invoices', inv], ['jobs', jobs]] as const) {
      for (const x of items) {
        hold[table] = hold[table].filter((h) => h.id !== x.id)
        hold[table].push(JSON.parse(JSON.stringify(x)))
      }
    }
    if (inv.length || jobs.length) {
      try {
        localStorage.setItem(key, JSON.stringify(hold))
      } catch {
        // Storage is full: do not sanitize, or the only copy is lost.
        this.notify("Couldn't keep your unsynced office changes. Free some phone storage, then switch roles again.", true)
        return false
      }
      for (const x of inv) held.invoices.push(x.id)
      for (const x of jobs) held.jobs.push(x.id)
      this.notify(`${inv.length + jobs.length} unsynced office change${inv.length + jobs.length > 1 ? 's' : ''} kept on this device. They upload when you sign back in as owner or admin.`, true)
    }
    this.meta.role = 'tech'
    this.saveMeta()
    return true
  }

  /** Tech -> owner/admin: hand the parked owner records back so they upload. */
  private restoreOwnerState() {
    const held = this.meta.ownerHeld
    if (!held || (!held.invoices.length && !held.jobs.length)) return
    let hold: { invoices?: Item[], jobs?: Item[] } = {}
    try { hold = JSON.parse(localStorage.getItem(this.metaKey + '.ownerHold') || '{}') } catch { return }
    const left = { invoices: [] as string[], jobs: [] as string[] }
    for (const table of ['invoices', 'jobs'] as const) {
      const list = this.list(table) as Item[]
      for (const id of held[table]) {
        const copy = hold[table]?.find((x) => x.id === id)
        if (!copy) continue
        const i = list.findIndex((x) => x.id === id)
        if (i >= 0) list[i] = copy
        else list.push(copy)
        if (table === 'jobs') (this.meta.ownerRestored ??= []).push(id)
      }
    }
    this.meta.ownerHeld = left
    try { localStorage.removeItem(this.metaKey + '.ownerHold') } catch { /* nothing to free */ }
  }

  private isTechCaptured(table: Table, id: string, local?: Item) {
    if (!this.canManage) return false
    if (table === 'jobs' && this.meta.ownerRestored?.includes(id)) return false
    if ((this.meta.techCaptured as Partial<Record<Table, string[]>> | undefined)?.[table]?.includes(id)) return true
    // An owner edit made before the post-switch pull landed is built on a
    // sanitized copy: treat it like a tech-captured one.
    const base = this.meta.synced[table]?.[id]
    return !!local && !!this.meta.refresh?.includes(table) && base !== undefined && base !== this.fpOf(local)
  }

  /**
   * Only dirty bases are written to storage (see dirtyBases), so after a
   * restart a record that was clean has no base. Its local copy matches the
   * last synced server copy, so that copy is its base: rebuild it here, or the
   * first edit made now would merge with no base and overwrite another device.
   * Tech-captured copies and tables awaiting a full refresh are not trusted.
   */
  private rebuildBases() {
    for (const table of ALL) {
      if (!hasRev(table) || this.meta.refresh?.includes(table)) continue
      const revs = this.meta.rev?.[table]
      if (!revs) continue
      for (const x of this.list(table) as Item[]) {
        if (revs[x.id] === undefined || this.bases.has(`${table}:${x.id}`)) continue
        if (this.meta.synced[table][x.id] !== this.fpOf(x)) continue
        if (this.isTechCaptured(table, x.id, x)) continue
        this.bases.set(`${table}:${x.id}`, JSON.stringify(x))
      }
    }
  }

  /**
   * If the app was closed at the wrong moment, the saved data can be missing
   * records the sync log says it has. Never treat that as "deleted here"
   * (that would delete them on the server): forget them and download that
   * table again instead.
   */
  private checkIntegrity() {
    for (const table of ALL) {
      const have = new Set((this.list(table) as Item[]).map((x) => x.id))
      const tomb = this.tombs(table)
      const lost = Object.keys(this.meta.synced[table]).filter((id) => !have.has(id) && !tomb.includes(id))
      if (!lost.length) continue
      for (const id of lost) delete this.meta.synced[table][id]
      delete this.meta.lastPull[table]
    }
  }

  // ------------------------------------------------------------ public API

  /** Ids each list had the last time we looked, to notice deletions. */
  private known = new Map<Table, Set<string>>()
  private remember(table: Table) {
    this.known.set(table, new Set((this.list(table) as Item[]).map((x) => x.id)))
  }
  private tombs(table: Table) {
    return ((this.meta.tomb ??= {})[table] ??= [])
  }

  /** Ids deleted on this device that the server has not confirmed yet. */
  tombstoneIds(table: Table): readonly string[] {
    return this.meta.tomb?.[table] ?? []
  }

  /**
   * These price book rows already match what the server just imported or
   * undid. Mark them saved so the next sync does not upload the older copy
   * over that price.
   */
  keepCatalog(ids: string[]) {
    for (const id of ids) {
      const item = this.s.catalog.find((c) => c.id === id)
      if (!item) continue
      this.meta.synced.catalog_items[id] = this.fpOf(item)
    }
    this.saveMeta()
  }

  /**
   * True if this item differs from the copy last synced with the server, i.e.
   * it holds a local edit. False right after a pull rewrote it in place: a
   * screen watching the item uses this to tell its own edits from the server's.
   */
  hasLocalEdits(table: Table, x: Item) {
    return !!this.meta.synced[table] && this.isDirty(table, x)
  }

  /** Upload soon (debounced). Call after any local change. */
  changed() {
    if (this.stopped) return
    this.stampFieldEdits()
    // Anything that vanished from a list since last time was deleted here.
    for (const table of ALL) {
      const now = new Set((this.list(table) as Item[]).map((x) => x.id))
      const before = this.known.get(table)
      const t = this.tombs(table)
      if (before) for (const id of before) if (!now.has(id) && !t.includes(id)) t.push(id)
      // Undo: it's back, so it's not deleted any more.
      for (let i = t.length - 1; i >= 0; i--) if (now.has(t[i]!)) t.splice(i, 1)
      this.known.set(table, now)
    }
    if (!this.canWrite()) return
    this.saveMeta()
    this.refreshPending()
    if (this.pausing || !this.status.pending) return
    // A retry is already scheduled and the dirty set is the one that just
    // failed: a screen re-writing the same state must not skip the backoff.
    // A new or edited row changes the signature and still syncs promptly.
    if (this.status.retrying && this.failSig !== '' && this.dirtySig() === this.failSig) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.run(), 1200)
  }

  /** Which rows were dirty when the last run failed and a retry was scheduled. */
  private failSig = ''

  /** Dirty rows (id + content) and pending deletes, as one string. */
  private dirtySig(): string {
    const parts: string[] = []
    if (this.settingsDirty()) parts.push('settings:' + fp(JSON.stringify(this.companySettings())))
    for (const table of ALL) {
      if (managerOnly(table) && !this.canManage) continue
      const list = this.list(table) as Item[]
      for (const x of list) if (this.isDirty(table, x)) parts.push(`${table}:${x.id}:${this.fpOf(x)}`)
      const ids = new Set(list.map((x) => x.id))
      for (const id of Object.keys(this.meta.synced[table])) if (!ids.has(id)) parts.push(`${table}:${id}:deleted`)
    }
    return parts.join('|')
  }

  /**
   * Write lists and the sync log now, from this same memory. Every save goes
   * through here (not a single list on its own): a list saved under another
   * tab's newer log looks like a local edit, and the next reload uploads it
   * over the server.
   */
  persist() {
    if (!this.canWrite()) return
    this.saveMeta()
  }

  /** Let the current run finish, and don't start another until stop() or a new Sync. */
  pause() {
    this.pausing = true
    clearTimeout(this.timer)
    clearTimeout(this.retryTimer)
    this.status.retrying = false
    this.reconnectNow = false
    this.probeDespiteOffline = false
    this.runViaOnline = false
  }

  /** Resolves when no run is in flight. */
  drain(): Promise<void> {
    return this.running ?? Promise.resolve()
  }

  /**
   * True when Save should say the edit is on this device and not wait for a pull.
   * A dead network can leave `navigator.onLine` true; a fetch that just failed
   * is the other signal.
   */
  knownOffline(): boolean {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
    if (this.status.state === 'offline') return true
    return this.fetchFailedAt > 0 && Date.now() - this.fetchFailedAt < 60_000
  }

  /**
   * The connection is gone. Settle now instead of waiting out the request
   * already in flight, and keep any local edit dirty so a later run uploads it.
   */
  noteOffline(): Promise<void> {
    saveMark('noteOffline')
    this.status.state = 'offline'
    this.status.error = ''
    this.fetchFailedAt = Date.now()
    if (!this.offlineSince) this.offlineSince = this.fetchFailedAt
    if (!this.running) {
      this.refreshPending()
      if (!this.stopped && !this.pausing) this.scheduleRetry()
      saveMark('noteOffline:idle')
      return Promise.resolve()
    }
    // The request may already be about to succeed. Without this, that pass
    // ends idle, Save says "Saved", and scheduleRetry skips a dirty edit.
    this.again = true
    if (!this.offlineAbort) {
      this.offlineAbort = true
      const current = this.ac
      this.ac = new AbortController()
      current.abort()
    }
    // Save does not wait on this promise. `again` makes a pass that still
    // succeeds recheck the connection, and the retry uploads what was missed.
    saveMark('noteOffline:release')
    return Promise.resolve()
  }

  /**
   * Signal is back: the window "online" event, which phones do not always
   * send. A long offline stretch leaves the next retry as far as a minute
   * out, so the chip sat on "Offline · N to upload" until Sync now (#176).
   * Drop that wait and probe now. The probe still runs when navigator.onLine
   * is wrong.
   */
  noteOnline(): Promise<void> {
    if (this.stopped || this.pausing) return Promise.resolve()
    if (this.runViaOnline) return this.running ?? Promise.resolve()
    this.retryDelay = RETRY_BASE_MS
    clearTimeout(this.retryTimer)
    if (this.running) {
      // A probe or pull still in flight started while offline. Abort it so
      // its failure cannot schedule the old long wait, then run again at once.
      // Leave a push alone. Rows may already be on the server, and cutting
      // the upload off would send them again.
      this.runViaOnline = true
      this.again = true
      this.reconnectNow = true
      if (!this.inPush && !this.offlineAbort && (this.status.state === 'offline' || this.knownOffline())) {
        this.offlineAbort = true
        const current = this.ac
        this.ac = new AbortController()
        current.abort()
      }
      return this.running
    }
    this.runViaOnline = true
    this.probeDespiteOffline = true
    const started = this.run()
    if (!this.running) {
      this.runViaOnline = false
      this.probeDespiteOffline = false
    }
    return started
  }

  /** Drop timers and abort the request in flight. The page is leaving or no longer the writer. */
  stop() {
    this.stopped = true
    setWriteStopped(true)
    this.pausing = true
    clearTimeout(this.timer)
    clearTimeout(this.retryTimer)
    this.status.retrying = false
    this.reconnectNow = false
    this.probeDespiteOffline = false
    this.runViaOnline = false
    if (this.onlineListening && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this.onOnline)
      this.onlineListening = false
    }
    this.ac.abort()
  }

  /** Set for the upload that starts at hide. Null for every other run. */
  private hiddenOk: (() => boolean) | null = null
  /** Last time `gate()` ran. A multi-second gap means the tab was frozen. */
  private lastBeat = 0
  /** Stays set once a hide-time flush sees a freeze-sized gap. */
  private froze = false

  /** The one write gate, plus this instance's own stop flag. */
  private canWrite() {
    return !this.stopped && this.writable()
  }

  /**
   * A hide-time upload uses `hiddenOk` instead of `writable()`, because the
   * tab is already suspect. Every other run stays on the normal gate.
   * A gap of more than 2s since the last check means this continuation woke
   * from a freeze: do not push.
   */
  private gate() {
    const now = Date.now()
    if (this.hiddenOk && this.lastBeat > 0 && now - this.lastBeat > 2000) this.froze = true
    this.lastBeat = now
    if (this.hiddenOk && this.froze) return false
    if (this.stopped) return false
    if (this.hiddenOk) return this.hiddenOk()
    return this.writable()
  }

  /**
   * The sync log may be written on a normal save, or during a hide-time flush
   * while the same gate that allowed the push still passes. Otherwise the next
   * sync would upload those rows again.
   */
  private logWritable() {
    if (this.stopped) return false
    // The hide-time flush must use gate(), which includes the freeze gap.
    if (this.hiddenOk) return this.gate()
    return this.writable()
  }

  /**
   * Every database call gives up after 20s. Bad signal can leave a request
   * hanging forever, and a hung request would block every sync after it (they
   * run one at a time) until the app is restarted.
   */
  private limit() {
    if (this.stopped) return AbortSignal.abort()
    const timeout = AbortSignal.timeout(20_000)
    return typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, this.ac.signal]) : timeout
  }

  /** Pull + push now. Safe to call repeatedly; runs one at a time. */
  run(hiddenOk?: () => boolean): Promise<void> {
    // QA aid, off by default: localStorage.setItem('qm.debugSyncCaller', '1')
    // logs who started each run, to find what bypasses the retry backoff.
    try {
      if (localStorage.getItem('qm.debugSyncCaller') === '1') {
        console.debug('[sync.run]', new Date().toISOString(), new Error().stack?.split('\n').slice(2, 6).join(' <- '))
      }
    } catch { /* storage blocked: no log */ }
    if (hiddenOk) {
      this.hiddenOk = hiddenOk
      this.froze = false
      this.lastBeat = Date.now()
    } else if (!this.hiddenOk?.()) {
      this.hiddenOk = null
      this.froze = false
    }
    if (!this.gate()) {
      saveMark('run:gate-closed')
      // A run that never starts must not leave a false Offline painted on
      // (#170 holds that state while a probe fails and navigator.onLine is
      // still true). A real offline browser stays offline.
      // The retry that just fired must not leave retrying set with nothing
      // scheduled, or the chip sits on "N to upload" (#176).
      if (!this.running) {
        this.stopIfUnconfirmed()
        this.status.retrying = false
        this.reconnectNow = false
        this.probeDespiteOffline = false
        this.runViaOnline = false
      }
      return Promise.resolve()
    }
    // Offline is known before any request. Waiting on one that already left
    // would hold Save on "Saving…" until the browser gives up (several
    // seconds). Drop it and let the retry send the local copy later.
    // A reconnect probe still runs: navigator.onLine is wrong on some phones.
    if (typeof navigator !== 'undefined' && navigator.onLine === false && !this.probeDespiteOffline) return this.noteOffline()
    if (this.pausing) return this.running ?? Promise.resolve()
    if (this.running) { this.again = true; return this.running }
    // The body must not start until `running` is set. When offline it would
    // finish instantly, its cleanup would run first, and `running` would then
    // be left pointing at a finished run forever, silently skipping every
    // sync until the app restarted. (Found by the offline test.)
    const p: Promise<void> = Promise.resolve().then(() => this.runLoop())
    this.running = p
    return p
  }

  private async runLoop(): Promise<void> {
    {
      this.staleRetries = 0
      // A refusal made in this run is not judged by this run's own repeat pulls.
      this.loopStartedAt = new Date().toISOString()
      try {
        do {
          this.again = false
          this.inPush = false
          if (!this.gate()) return this.stopIfUnconfirmed()
          if (await this.sessionMismatch()) { this.abandon(); return this.stopIfUnconfirmed() }
          if (!this.gate()) return this.stopIfUnconfirmed()
          this.refreshPending()
          if (typeof navigator !== 'undefined' && navigator.onLine === false && !this.probeDespiteOffline) {
            this.status.state = 'offline'
            saveMark('loop:offline')
            return
          }
          // DevTools "Offline", and some phones, leave navigator.onLine true
          // while every request fails. The probe still has to run — a phone
          // often never fires "online" — but painting "syncing" hid the chip
          // for the whole failing request, several seconds at a time (#170).
          // Stay on the last real result (offline, or a sync problem) until a
          // pull and push actually finish.
          const failed = this.status.state === 'error' || this.knownOffline()
          if (!failed) this.status.state = 'syncing'
          else if (this.status.state !== 'error') this.status.state = 'offline'
          saveMark('pull:start')
          await this.pull()
          saveMark('pull:end')
          if (!this.gate()) return this.stopIfUnconfirmed()
          // A refused payment on an invoice the office deleted can never save.
          // Confirm that with the server before dropping the local copy.
          await this.dropGoneTechInvoiceRefusals()
          if (!this.gate()) return this.stopIfUnconfirmed()
          saveMark('push:start')
          // Let related warranties and invoices upload before delivery. A
          // later sync error must not strand a committed completion.
          try {
            await this.push()
          } finally {
            if (this.jobUploadCommitted && !this.stopped) this.afterJobUpload?.()
            this.jobUploadCommitted = false
          }
          saveMark('push:end')
          if (!this.gate()) return this.stopIfUnconfirmed()
          this.status.state = 'idle'
          this.fetchFailedAt = 0
          this.offlineSince = 0
          this.status.error = ''
          this.status.lastSynced = new Date().toISOString()
          if (!this.gate()) return
          localStorage.setItem(this.metaKey + '.at', this.status.lastSynced)
        } while (this.again)
      } catch (e) {
        if (this.stopped) return
        // The offline path already set the state, then aborted the fetch.
        // Leave it offline: the pass did not upload, so Save must not say it did.
        const name = (e as Error)?.name ?? ''
        const msg = (e as Error)?.message ?? String(e)
        // The server answered, so it is not a network failure, whatever the
        // message says (a trigger's text can contain "fetch" or "network").
        // PostgREST/Postgres errors carry a code; HTTP errors carry a status.
        // supabase-js reports a dead fetch with an empty code and no status.
        const err = e as { code?: unknown, status?: unknown }
        const serverAnswered = (typeof err?.code === 'string' && err.code !== '')
          || (typeof err?.status === 'number' && err.status >= 400)
        const network = name === 'TimeoutError' || name === 'AbortError'
          || (typeof navigator !== 'undefined' && navigator.onLine === false)
          || (!serverAnswered && /fetch|network|load failed|failed to fetch|networkerror|aborted|timed out/i.test(msg))
        if (name === 'AbortError' && !network) return
        if (network) {
          this.status.state = 'offline'
          this.status.error = ''
          this.fetchFailedAt = Date.now()
          if (!this.offlineSince) this.offlineSince = this.fetchFailedAt
          return
        }
        this.status.state = 'error'
        this.status.error = msg
      } finally {
        this.refreshPending()
        this.running = null
        this.offlineAbort = false
        this.hiddenOk = null
        this.froze = false
        this.probeDespiteOffline = false
        this.runViaOnline = false
        this.inPush = false
        if (!this.stopped && !this.pausing) this.scheduleRetry()
        this.failSig = this.status.retrying ? this.dirtySig() : ''
      }
    }
  }

  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private retryDelay = RETRY_BASE_MS
  /**
   * Window "online" landed while a probe was still failing. When that probe
   * ends, start another immediately instead of the grown backoff (#176).
   */
  private reconnectNow = false
  /** This run is the probe noteOnline() just started. A second online must not abort it. */
  private runViaOnline = false
  /**
   * Probe even if navigator.onLine is false. Phones get that wrong, and the
   * online event is how we find out the network is back (#176).
   */
  private probeDespiteOffline = false
  /** True once this run has entered push. noteOnline does not abort an upload. */
  private inPush = false
  /** True once job rows were sent to the server. The store reads and clears it to decide whether to deliver assignment emails. */
  private jobUploadCommitted = false
  jobsPushed = false
  private onOnline = () => { void this.noteOnline() }
  private onlineListening = false
  /**
   * Changes still waiting after a failed or offline attempt: try again soon
   * (3s, 6s, then every 12s for network failures; up to 60s for server errors
   * and stale-revision retries; 30s once truly offline for 3+ minutes) instead of waiting for the next "online"
   * event, which phones don't always send when signal comes back.
   *
   * A network failure while the browser still says online stays on the 3s
   * probe. DevTools "Offline" and some phones leave navigator.onLine true
   * and never fire "online" when the network returns (#170). A real offline
   * (navigator.onLine false) still backs off, and noteOnline() drops that
   * wait. A server error (state 'error') backs off too: retrying it every
   * 3s would not fix an RLS denial or a 500.
   */
  private scheduleRetry() {
    clearTimeout(this.retryTimer)
    this.status.retrying = false
    const immediate = this.reconnectNow
    this.reconnectNow = false
    if (!this.status.pending) { this.staleLeftover = false; this.retryDelay = RETRY_BASE_MS; return }
    // Stale-revision retries stop after three passes and the run ends idle,
    // which used to skip the retry entirely. Those records are still dirty:
    // pick them up on the next tick, then back off so a row the server keeps
    // skipping can't spin.
    if (this.staleLeftover) {
      this.staleLeftover = false
      const delay = immediate || this.retryDelay === RETRY_BASE_MS ? 0 : this.retryDelay
      this.retryTimer = setTimeout(() => this.run(), delay)
      this.retryDelay = Math.min(Math.max(this.retryDelay, RETRY_BASE_MS) * 2, RETRY_SERVER_MAX_MS)
      this.status.retrying = true
      return
    }
    // A finished run can still have uploadable leftovers: a customer or job
    // whose upsert returned no row, or an invoice waiting on its job. Retry
    // those. Held warranties and refused rows stay put until the person acts.
    if (this.status.state === 'idle') {
      if (!this.hasUploadablePending()) { this.retryDelay = RETRY_BASE_MS; return }
      const delay = immediate ? 0 : Math.min(this.retryDelay, RETRY_MAX_MS)
      this.retryTimer = setTimeout(() => this.run(), delay)
      this.retryDelay = immediate ? RETRY_BASE_MS : Math.min(this.retryDelay * 2, RETRY_MAX_MS)
      this.status.retrying = true
      return
    }
    const browserOnline = typeof navigator === 'undefined' || navigator.onLine !== false
    const shortProbe = browserOnline && this.status.state === 'offline'
    const cap = retryCap(
      this.status.state === 'error' ? 'server' : 'network',
      this.offlineSince ? Date.now() - this.offlineSince : 0,
      !browserOnline,
    )
    const delay = immediate ? 0 : (shortProbe ? RETRY_BASE_MS : Math.min(this.retryDelay, cap))
    // The timed retry probes even when navigator.onLine is false: some phones
    // leave it false and never fire "online" once signal returns (#184).
    this.retryTimer = setTimeout(() => {
      if (this.status.pending && this.status.state !== 'error') this.probeDespiteOffline = true
      void this.run()
    }, delay)
    this.retryDelay = immediate || shortProbe ? RETRY_BASE_MS : Math.min(this.retryDelay * 2, cap)
    if (immediate) {
      this.probeDespiteOffline = true
      this.runViaOnline = true
    }
    this.status.retrying = true
  }

  /** Owner/admin: set the company's next quote number. */
  async setNextNumber(n: number) {
    const { error } = await this.db.from('organizations').update({ next_quote_number: n }).eq('id', this.orgId)
    if (error) throw error
  }

  // ------------------------------------------------------------ pull

  private async pull() {
    const first = this.meta.first
    this.pullLiveInvoices.clear()
    this.pulledDeletedInvoices.clear()

    // Company settings + quote counter. Snapshot first: a brand color or logo
    // set while the request is in flight must survive the merge below.
    const before = this.canManage ? JSON.parse(JSON.stringify(this.companySettings())) as Partial<Settings> : null
    const { data: org, error: orgErr } = await this.db.from('organizations')
      .select('settings, next_quote_number, next_invoice_number, tech_claim_enabled').eq('id', this.orgId).abortSignal(this.limit()).single()
    if (orgErr) throw orgErr
    if (!this.gate()) return
    this.status.techClaimEnabled = (org as { tech_claim_enabled?: boolean }).tech_claim_enabled === true
    this.status.settingsReady = true
    this.s.settings.nextNumber = Math.max(this.s.settings.nextNumber || 0, org.next_quote_number)
    this.s.settings.nextInvoiceNumber = Math.max(this.s.settings.nextInvoiceNumber || 0, org.next_invoice_number ?? 0)
    const remoteRaw = (org.settings ?? {}) as Partial<Settings>
    // Techs cannot view customer notification settings. Drop those keys on pull
    // so they never land in this device's company settings.
    const remote = (this.canManage ? remoteRaw : stripNotificationSettings({ ...remoteRaw } as Record<string, unknown>)) as Partial<Settings>
    if (!this.canManage) {
      for (const key of NOTIFICATION_SETTING_KEYS) delete this.s.settings[key]

    }
    const hasRemote = Object.keys(remote).length > 0
    const localDirty = fp(JSON.stringify(this.companySettings())) !== this.meta.settings
    if (hasRemote && (first || !localDirty)) {
      const kept = before ? changedKeys(before, this.companySettings()) : []
      Object.assign(this.s.settings, withoutKeys(remote, kept))
      // As if only the remote had been applied, so kept local edits stay dirty
      // and push on this same sync.
      this.meta.settings = fp(JSON.stringify(before ? withoutKept(this.companySettings(), before, kept) : this.companySettings()))
    }

    let emptyPricebook = true
    for (const table of ORDER) {
      if (!this.gate()) return
      const since = first ? null : this.meta.lastPull[table]
      const overlap = since ? new Date(Date.parse(since) - 5000).toISOString() : null
      let rows: Array<{ id: string, data: Item, deleted: boolean, updated_at: string, position?: number, number?: number, view_count?: number, last_viewed_at?: string | null, rev?: number }>
      let error: { message?: string } | null
      if (!this.canManage && table === 'quotes') {
        const result = await this.db.rpc('tech_quote_rows', { p_org_id: this.orgId, p_since: overlap }).abortSignal(this.limit())
        rows = (result.data ?? []) as typeof rows
        error = result.error
      } else if (!this.canManage && table === 'jobs') {
        const result = await this.db.rpc('tech_job_rows', { p_org_id: this.orgId, p_since: overlap }).abortSignal(this.limit())
        rows = (result.data ?? []) as typeof rows
        error = result.error
      } else if (!this.canManage && table === 'catalog_items') {
        const result = await this.db.rpc('tech_catalog_rows', { p_org_id: this.orgId, p_since: overlap }).abortSignal(this.limit())
        rows = (result.data ?? []) as typeof rows
        error = result.error
      } else if (!this.canManage && table === 'templates') {
        const result = await this.db.rpc('tech_template_rows', { p_org_id: this.orgId, p_since: overlap }).abortSignal(this.limit())
        rows = (result.data ?? []) as typeof rows
        error = result.error
      } else if (!this.canManage && table === 'invoices') {
        const result = await this.db.rpc('tech_invoice_rows', { p_org_id: this.orgId, p_since: overlap }).abortSignal(this.limit())
        rows = (result.data ?? []) as typeof rows
        error = result.error
      } else {
        const page = (from: number) => {
          let query = this.db.from(table).select('*').eq('org_id', this.orgId).order('updated_at').order('id').abortSignal(this.limit())
          if (overlap) query = query.gte('updated_at', overlap)
          return from === 0 ? query.limit(PAGE) : query.range(from, from + PAGE - 1)
        }
        // Page past the row cap so a full pull can't leave stale copies behind.
        rows = []
        error = null
        for (let from = 0; ; from += PAGE) {
          const result = await page(from)
          if (result.error) { error = result.error; break }
          const got = (result.data ?? []) as typeof rows
          rows.push(...got)
          if (got.length < PAGE) break
          if (!this.gate()) return
        }
      }
      if (error) throw error
      if (managerOnly(table) && rows.some((r) => !r.deleted)) emptyPricebook = false
      if (table === 'invoices') {
        for (const row of rows) {
          if (row.deleted) {
            this.pulledInvoices.delete(row.id)
            this.pulledDeletedInvoices.add(row.id)
          } else {
            this.pulledDeletedInvoices.delete(row.id)
            this.pullLiveInvoices.add(row.id)
            this.pulledInvoices.set(row.id, { ...(row.data as Invoice), id: row.id })
          }
        }
      }
      this.merge(table, rows, first)
      const last = rows.at(-1)?.updated_at
      if (last) this.meta.lastPull[table] = last
    }

    // Every table has been merged: local copies are server copies again.
    delete this.meta.refresh
    // A refused-job mark is NOT cleared here. A tech never gets back a job they
    // can't see, so an absent job says nothing: clearing on the next run would
    // flip the chip to "All synced" while the job is still refused (#204). It
    // clears when the job comes back (pruneRefused) or on Dismiss.

    if (first) {
      // Brand-new company with nothing in it: owner/admin starts from the
      // built-in pricebook (or what was on this device before sign-in).
      if (emptyPricebook && this.canManage && !this.s.catalog.length && !this.s.templates.length) this.seed()
      // A tech never uploads pricebook/templates, so anything local that the
      // database doesn't have is stale: drop it.
      if (!this.canManage) {
        queueMicrotask(() => { this.remember('catalog_items'); this.remember('templates') })
        this.s.catalog = this.s.catalog.filter((c) => this.meta.synced.catalog_items[c.id])
        this.s.templates = this.s.templates.filter((t) => this.meta.synced.templates[t.id])
      }
      this.meta.first = false
    }
    if (!this.gate()) return
    this.snapshotFields()
    this.saveMeta()
    this.announceDropped()
  }

  private merge(table: Table, rows: Array<{ id: string, data: Item, deleted: boolean, updated_at?: string, position?: number, number?: number, view_count?: number, last_viewed_at?: string | null, rev?: number }>, first: boolean) {
    if (table === 'quotes') {
      for (const r of rows) {
        if (r.deleted) { delete this.s.activity[r.id]; continue }
        const cur = this.s.activity[r.id]
        if (r.view_count && (cur?.views !== r.view_count || cur?.lastViewed !== r.last_viewed_at)) {
          this.s.activity[r.id] = { views: r.view_count, lastViewed: r.last_viewed_at ?? null }
        }
      }
    }
    const list = this.list(table) as Item[]
    const synced = this.meta.synced[table]
    // Techs can't upload pricebook/templates, so the server copy always wins there.
    const forced = managerOnly(table) && !this.canManage
    for (const row of rows) {
      const i = list.findIndex((x) => x.id === row.id)
      const local = i >= 0 ? list[i] : undefined
      const dirty = !!local && !first && this.isDirty(table, local)
      // A "gone" mark only clears when the office brings back a live row.
      // A deleted row keeps or sets a permanent "gone" mark, so the backfill
      // never rebuilds a warranty the office removed from its completed job.
      if (table === 'warranties') {
        if (!row.deleted) delete this.meta.refusedWarranties?.[row.id]
        else if (!this.meta.refusedWarranties?.[row.id]?.gone) {
          // Set the mark even when the job is not on this device yet (or was
          // reassigned off it): the job can arrive later, and without the
          // mark the backfill would rebuild the removed warranty (#200).
          const job = this.s.jobs.find((j) => warrantyIdForJob(j.id) === row.id)
          if (job || row.id.startsWith('w_')) (this.meta.refusedWarranties ??= {})[row.id] = { jobUpdatedAt: job?.updatedAt ?? '', noticed: true, gone: true }
          else delete this.meta.refusedWarranties?.[row.id]
        }
        delete this.meta.heldWarranties?.[row.id]
      }
      if (row.deleted) {
        if (table === 'customers') rememberDeletedCustomer(this.orgId, row.id)
        if (this.isTechCaptured(table, row.id, local)) this.dropTechCopy(table, row.id, local, true)
        if (local && (!dirty || forced)) list.splice(i, 1)
        delete synced[row.id]
        // Brought back here after the deletion reached the server (Undo):
        // upload it against the deletion's revision so it isn't skipped.
        if (local && dirty && !forced && hasRev(table) && row.rev != null) this.revs(table)[row.id] = row.rev
        else this.forgetRev(table, row.id)
        continue
      }
      if (dirty && !forced) {
        // Keep local edits (they upload next), but always take the server's
        // quote number, and an approval signed from the customer's link.
        if (numbered(table) && row.number != null) (local as Quote | Invoice).number = row.number
        if (table === 'quotes') takeApproval(local as Quote, row.data as Quote)
        if (table === 'invoices') {
          const raw = this.bases.get(`invoices:${row.id}`)
          takePayment(local as Invoice, row.data as Invoice, raw ? JSON.parse(raw) as Invoice : undefined)
        }
        // A clean invoice is not saved with its merge base. The pre-#625
        // client could dirty it and keep a refusal without ever storing that
        // base. The pulled row is the server copy when the revision is unchanged.
        if (!this.canManage && table === 'invoices' && row.rev != null && this.revs(table)[row.id] === row.rev && !this.bases.has(`invoices:${row.id}`)) {
          this.bases.set(`invoices:${row.id}`, JSON.stringify({ ...(row.data as object), id: row.id }))
        }
        if (hasRev(table) && row.rev != null) {
          const known = this.revs(table)[row.id]
          // A missing revision is stale too. After an iPhone restart the sync
          // log can come back without rev; skipping the merge then uploads this
          // copy against the newer server rev and wipes the other device's save.
          if (known !== row.rev) {
            // Someone else saved since this copy's revision: put this device's
            // changes on top of theirs, then upload against their revision.
            const server = { ...row.data, id: row.id }
            const base = this.bases.get(`${table}:${row.id}`)
            const mine = JSON.parse(JSON.stringify(local))
            if (base) {
              const parsed = JSON.parse(base) as Record<string, unknown>
              const merged = merge3(parsed, mine, server) as Record<string, unknown>
              const decided = preferNewerSameField({
                base: parsed,
                mine,
                theirs: server,
                merged,
                stamps: this.meta.fieldEdits?.[table]?.[row.id],
                serverAt: row.updated_at || (typeof (server as { updatedAt?: unknown }).updatedAt === 'string' ? (server as unknown as { updatedAt: string }).updatedAt : ''),
                baseClock: this.meta.baseClock?.[table]?.[row.id],
                fallbackLocalAt: typeof (mine as { updatedAt?: unknown }).updatedAt === 'string' ? (mine as unknown as { updatedAt: string }).updatedAt : '',
              })
              reconcile(local as unknown as Record<string, unknown>, decided.merged as Record<string, unknown>)
              if (decided.dropped.length) {
                this.parkDroppedFields(table, row.id, mine, decided.dropped)
                this.notify(replacedEditNotice(decided.dropped), true, {
                  label: 'Restore my version',
                  run: () => { this.restoreReplacedEdit(table, row.id) },
                })
              }
              this.dropFieldEdits(table, row.id, decided.merged, server)
            } else {
              // No merge base: this device cannot prove which fields it changed.
              // Using the server copy as the base would let every local
              // difference win and wipe the other device's edit. Keep theirs,
              // park ours, and do not upload the unmerged copy.
              this.parkLostBase(table, row.id, mine)
              reconcile(local as unknown as Record<string, unknown>, server as Record<string, unknown>)
            }
            this.bases.set(`${table}:${row.id}`, JSON.stringify(server))
            this.rememberBaseClock(table, row.id, row.updated_at)
            this.snapshotRecord(table, local)
            if (sameJson(local, server)) {
              synced[row.id] = this.fpOf(local)
              this.clearFieldEdits(table, row.id)
            }
          }
          this.revs(table)[row.id] = row.rev
        }
        continue
      }
      // Deleted here but the deletion hasn't uploaded yet: don't bring it back.
      if (!local && !forced && (this.tombs(table).includes(row.id) || (!first && synced[row.id]))) continue
      if (table === 'customers') forgetDeletedCustomer(this.orgId, row.id)
      const data = { ...row.data, id: row.id } as Item
      // JSON clone, not structuredClone: `local` is a Vue reactive proxy, which structuredClone rejects (DataCloneError) and aborts the whole pull.
      if (this.isTechCaptured(table, row.id, local)) this.dropTechCopy(table, row.id, local ? JSON.parse(JSON.stringify(local)) as Item : undefined, false)
      // Fingerprint each side once. Only a reconcile can change `local`, and it
      // can reorder keys, so that case alone fingerprints `local` again.
      const fpData = this.fpOf(data)
      let fpSynced = fpData
      if (local) {
        // Update the existing object in place rather than swapping it: screens
        // that are open (e.g. the option editor) hold references into it, and
        // a swap would leave them editing a detached copy.
        if (this.fpOf(local) !== fpData) { reconcile(local, data); fpSynced = this.fpOf(local) }
      } else list.push(data)
      synced[row.id] = fpSynced
      if (hasRev(table) && row.rev != null) {
        this.revs(table)[row.id] = row.rev
        this.bases.set(`${table}:${row.id}`, JSON.stringify(data))
        this.rememberBaseClock(table, row.id, row.updated_at)
        this.clearFieldEdits(table, row.id)
      }
      if (local) this.snapshotRecord(table, local)
    }
    // First sync: lay pricebook/templates out in the order they were saved.
    if (first && managerOnly(table)) {
      const pos = new Map(rows.map((r) => [r.id, r.position ?? 0]))
      const known = list.filter((x) => pos.has(x.id)).sort((a, b) => pos.get(a.id)! - pos.get(b.id)!)
      list.splice(0, list.length, ...known, ...list.filter((x) => !pos.has(x.id)))
    }
    if (table === 'quotes') this.s.quotes.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')))
    // What the server added/removed isn't a local deletion.
    this.remember(table)
  }

  // ------------------------------------------------------------ push

  /**
   * This tab is no longer allowed to write mid-run. Drop Syncing, and drop a
   * false Offline too: #170 keeps that paint while a probe fails even though
   * navigator.onLine is still true, and nothing else clears it once the run
   * stops. A browser that is actually offline stays offline.
   */
  private stopIfUnconfirmed() {
    if (this.status.state === 'syncing') this.status.state = 'idle'
    else if (this.status.state === 'offline' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
      this.status.state = 'idle'
    }
  }

  /**
   * True when the client is signed in as someone other than the person this
   * copy belongs to (a session swap this tab did not stop in time). Then every
   * request would go out under the wrong token, so the engine stops for good (abandon);
   * the sign-in or membership refresh starts a fresh one for the new person.
   * No session, or a failed lookup, is not a mismatch.
   */
  private async sessionMismatch(): Promise<boolean> {
    if (!this.sessionUserId) return false
    try {
      const { data } = await this.db.auth.getSession()
      const id = data.session?.user?.id
      return !!id && id !== this.sessionUserId
    } catch {
      return false
    }
  }

  /** Stop this engine only. Unlike stop(), leaves the app-wide write gate alone: a newer store may already own it. */
  private abandon() {
    this.stopped = true
    this.pausing = true
    clearTimeout(this.timer)
    clearTimeout(this.retryTimer)
    this.status.retrying = false
    this.ac.abort()
  }

  private async push() {
    // Set before any upload request. noteOnline aborts a probe or a pull,
    // and leaves this alone so a row already accepted is not sent twice.
    this.inPush = true
    if (!this.gate()) return
    if (await this.sessionMismatch()) { this.abandon(); return }
    if (!this.gate()) return
    for (const table of ORDER) {
      this.refusedThisPush = new Set()
      if (!this.gate()) return
      if (managerOnly(table) && !this.canManage) continue
      // Local copies may still be sanitized tech copies until the full pull merges.
      if (this.meta.refresh?.includes(table)) continue
      const list = this.list(table) as Item[]
      const synced = this.meta.synced[table]
      const dirty = list.filter((x) => {
        if (!this.isDirty(table, x) || this.rowRefused(table, x) || this.rowStuck(table, x)) return false
        // A bill can be created mid-push, after jobs were snapshotted.
        // Hold a new invoice only while that job is still on this device and
        // has not uploaded. A job that is gone locally, or an invoice with no
        // job id, uploads as before so it cannot stay dirty forever.
        if (table === 'invoices' && !synced[x.id]) {
          const jobId = (x as Invoice).jobId
          const job = jobId ? this.s.jobs.find(j => j.id === jobId) : undefined
          // A refused job will not upload, so its new invoice must not sit
          // in the outbox as "uploading" forever.
          if (job && this.rowRefused('jobs', job)) {
            this.holdRefusedRow('invoices', x.id, x)
            return false
          }
          if (jobId && job && !Object.hasOwn(this.meta.synced.jobs, jobId)) return false
        }
        return true
      })
      const ids = new Set(list.map((x) => x.id))
      const removed = [...new Set([
        ...this.tombs(table).filter((id) => !ids.has(id)),
        ...Object.keys(synced).filter((id) => !ids.has(id)),
      ])]

      if (dirty.length) {
        if (table === 'jobs') this.jobsPushed = true
        // Snapshot exactly what we send, so edits made during the upload aren't
        // mistaken for uploaded.
        const seen = new Set<string>()
        const rows = dirty.filter((x) => {
          if (seen.has(x.id)) return false
          seen.add(x.id)
          // A delete that has not reached the server yet must not be revived
          // by a late upload of the same id.
          if (this.tombs(table).includes(x.id)) return false
          return true
        }).map((x) => ({
          org_id: this.orgId,
          id: x.id,
          data: JSON.parse(JSON.stringify(x)) as Item,
          deleted: false,
          ...(hasRev(table) ? { rev: this.revs(table)[x.id] ?? 0 } : {}),
          ...(numbered(table) ? { number: (x as Quote | Invoice).number ?? null } : managerOnly(table) ? { position: list.indexOf(x) } : {}),
        }))
        if (!this.gate()) return
        let data: Array<{ id: string, number?: number, data?: Quote & Invoice, rev?: number, updated_at?: string }> = []
        let error: { message?: string, code?: unknown } | null = null
        if (!this.canManage && table === 'quotes') {
          for (const row of rows) {
            if (!this.gate()) return
            const result = await this.db.rpc('tech_upsert_quote', {
              p_org_id: this.orgId, p_id: row.id, p_number: (row as { number?: number }).number ?? null, p_data: row.data, p_rev: (row as { rev?: number }).rev ?? 0,
            }).abortSignal(this.limit())
            if (result.error) { error = result.error; break }
            data.push(...((result.data ?? []) as typeof data))
          }
        } else if (!this.canManage && table === 'jobs') {
          // A permission refusal (42501, e.g. the job was reassigned while
          // this tech was offline) is terminal: roll the job back to the
          // server's copy instead of retrying it forever. Other errors
          // still throw and retry.
          const refusedJobs = new Set<string>()
          for (const row of rows) {
            if (!this.gate()) return
            const base = this.bases.get(`jobs:${row.id}`)
          const payload = keepSavedAssignees(
            { ...(row.data as Job) },
            base ? JSON.parse(base) as Job : null,
          )
          const result = await this.db.rpc('tech_upsert_job', {
              p_org_id: this.orgId, p_id: row.id, p_data: payload, p_rev: (row as { rev?: number }).rev ?? 0,
            }).abortSignal(this.limit())
            if (!this.gate()) return
            if (result.error) {
              if (result.error.code === '42501') {
                refusedJobs.add(row.id)
                // Also removes this job's never-uploaded warranty, so the
                // warranties table below cannot send it.
                await this.holdRefusedJob(row.id)
                continue
              }
              error = result.error
              break
            }
            data.push(...((result.data ?? []) as typeof data))
          }
          this.refusedThisPush = refusedJobs
        } else if (!this.canManage && table === 'warranties') {
          // Techs write warranties only through tech_upsert_warranty.
          // An existing record is claims-only there: a visit link is
          // kept when the server claim doesn't have one, and a claim
          // outcome is refused. Terms, voids and transfers stay
          // office-only. A new record is rebuilt from the completed
          // job (the device cannot set terms), and that same function
          // supersedes older coverage on the job's equipment. The
          // local supersede on the older record does not survive the
          // claims-only merge, so the server has to apply it.
          const refused = new Set<string>()
          for (const row of rows) {
            if (!this.gate()) return
            if (this.warrantyStillRefused(row.id)) { refused.add(row.id); await this.holdRefusedWarranty(row.id); continue }
            const result = await this.db.rpc('tech_upsert_warranty', {
              p_org_id: this.orgId, p_id: row.id, p_data: row.data, p_rev: (row as { rev?: number }).rev ?? 0,
            }).abortSignal(this.limit())
            if (!this.gate()) return
            // A refused warranty must not stop invoices and photos.
            if (result.error) {
              if (result.error.code === '42501') { refused.add(row.id); await this.holdRefusedWarranty(row.id); continue }
              // WD410: the office deleted this warranty. No pull needed.
              if (result.error.code === 'WD410') { refused.add(row.id); this.markWarrantyGone(row.id); continue }
              // A guard rejection (23514) will not succeed on retry. Hold it
              // the same way a rejected table upsert is held (#216).
              if (isPermanentRejection(result.error)) { refused.add(row.id); this.holdRefusedRow('warranties', row.id, row.data); continue }
              error = result.error
              break
            }
            delete this.meta.refusedWarranties?.[row.id]
            delete this.meta.heldWarranties?.[row.id]
            this.toldExistingRefusal.delete(row.id)
            data.push(...((result.data ?? []) as typeof data))
          }
          this.refusedThisPush = refused
        } else if (!this.canManage && table === 'invoices') {
          // Techs record a payment only through tech_record_invoice_payment.
          // A view, a status settle, or a leftover non-payment edit is not a
          // payment: drop it quietly instead of uploading and alarming.
          const refused = new Set<string>()
          for (const row of rows) {
            if (!this.gate()) return
            const snapshot = row.data as Invoice
            const live = this.s.invoices.find((inv) => inv.id === row.id) ?? snapshot
            // A payment recorded while an earlier invoice was uploading is on
            // the live copy, not the snapshot taken when this push started.
            if (!this.techInvoiceAddsPayment(row.id, live) && !this.techInvoiceAddsPayment(row.id, snapshot)) {
              if (this.dropTechInvoiceNoise(row.id, snapshot)) this.again = true
              else refused.add(row.id)
              continue
            }
            const payload = this.techInvoiceAddsPayment(row.id, live) ? JSON.parse(JSON.stringify(live)) as Invoice : snapshot
            row.data = payload
            const result = await this.db.rpc('tech_record_invoice_payment', {
              p_org_id: this.orgId, p_id: row.id, p_data: payload, p_rev: (row as { rev?: number }).rev ?? 0,
            }).abortSignal(this.limit())
            if (!this.gate()) return
            if (result.error) {
              if (isPermanentRejection(result.error)) { refused.add(row.id); this.holdRefusedRow('invoices', row.id, row.data); continue }
              error = result.error
              break
            }
            data.push(...((result.data ?? []) as typeof data))
          }
          this.refusedThisPush = refused
        } else {
          const sel = table === 'quotes' || table === 'invoices' ? 'id, number, data, rev, updated_at' : hasRev(table) ? 'id, rev, updated_at' : 'id, updated_at'
          const send = (batch: typeof rows) => this.db.from(table).upsert(batch, { onConflict: 'org_id,id' }).abortSignal(this.limit()).select(sel)
          const result = await send(rows)
          data = (result.data ?? []) as unknown as typeof data
          error = result.error
          if (error && isPermanentRejection(error)) {
            // One bad row must not block every later table and row (#216).
            // Send the rows one at a time; the rejected ones are held back
            // and surfaced, the rest upload.
            error = null
            data = []
            const refused = new Set<string>()
            for (const row of rows) {
              if (!this.gate()) return
              const one = await send([row])
              if (!this.gate()) return
              if (one.error) {
                if (isPermanentRejection(one.error)) { refused.add(row.id); this.holdRefusedRow(table, row.id, row.data); continue }
                error = one.error
                break
              }
              data.push(...((one.data ?? []) as unknown as typeof data))
            }
            this.refusedThisPush = refused
          }
        }
        if (error) throw error
        // The server skipped these: its copy is newer than the one they were
        // based on. Download again (rewinding the pull a little so the newer
        // copy is surely included), combine, and upload in the same run.
        if (table === 'jobs' && data.length) this.jobUploadCommitted = true
        const saved = new Set(data.map((r) => r.id))
        // Customers, equipment, and photos have no revision, but an upsert that
        // returns no row still left the local copy dirty. Retry those too:
        // otherwise a finished run sits idle on "N changes uploading".
        const skipped = rows.filter((row) => !saved.has(row.id) && !this.refusedThisPush.has(row.id))
        const stillMissing: typeof skipped = []
        for (const row of skipped) {
          const key = `${table}:${row.id}`
          const n = (this.missingUploads.get(key) ?? 0) + 1
          this.missingUploads.set(key, n)
          // A 200 with no row is not a save. Retry a few times, then hold it
          // so a row the server keeps omitting cannot rewrite every few seconds.
          if (n >= 8) this.holdStuckRow(table, row.id, row.data)
          else stillMissing.push(row)
        }
        if (stillMissing.length && this.staleRetries < 3) {
          this.staleRetries++
          this.again = true
          const since = this.meta.lastPull[table]
          if (since) this.meta.lastPull[table] = new Date(Date.parse(since) - 120_000).toISOString()
        } else if (stillMissing.length) {
          this.staleLeftover = true
        }
        for (const r of data) {
          const previousInvoiceBase = table === 'invoices' ? this.bases.get(`invoices:${r.id}`) : undefined
          if (hasRev(table) && r.rev != null) {
            this.revs(table)[r.id] = r.rev
            const sentRow = rows.find((row) => row.id === r.id)!.data
            this.bases.set(`${table}:${r.id}`, JSON.stringify(r.data ? { ...(r.data as object), id: r.id } : sentRow))
            this.clearFieldEdits(table, r.id)
          }
          await this.rememberUploadedClock(table, r)
          const local = list.find((x) => x.id === r.id)
          const sent = rows.find((row) => row.id === r.id)!.data
          if (!local) {
            // Deleted on this device while it was uploading. Remember that the
            // server has it, so the deletion is sent next (and a pull in the
            // meantime doesn't bring it back).
            synced[r.id] = this.fpOf(sent)
            this.again = true
            continue
          }
          const unchangedSinceSend = this.fpOf(local) === this.fpOf(sent)
          // The server may have given the quote a different number.
          if (numbered(table) && r.number != null) {
            (local as Quote | Invoice).number = r.number;
            (sent as Quote | Invoice).number = r.number
          }
          // The server kept an approval this device hadn't seen yet (the
          // customer signed from their link). Show it now, not on the next change.
          if (table === 'quotes' && r.data) {
            takeApproval(local as Quote, r.data)
            takeApproval(sent as Quote, r.data)
          }
          // Same for a payment recorded on another device.
          if (table === 'invoices' && r.data) {
            const previous = previousInvoiceBase ? JSON.parse(previousInvoiceBase) as Invoice : undefined
            const sentInvoice = sent as Invoice
            // Every payment sent in this push is part of the base. A payment
            // the server omitted (tombstoned or rejected) is then dropped,
            // while a payment recorded on local after the send stays.
            const base = {
              ...(previous ?? sentInvoice),
              id: r.id,
              payments: mergePayments(previous ? paymentsOf(previous) : [], paymentsOf(sentInvoice)),
            } as Invoice
            takePayment(local as Invoice, r.data, base)
            takePayment(sent as Invoice, r.data, base)
          }
          if (unchangedSinceSend) synced[r.id] = this.fpOf(local)
          this.missingUploads.delete(`${table}:${r.id}`)
        }
      }

      // A sign-out wipes the lists in place and leaves the synced-id record.
      // Those missing ids are not a user delete. An empty list, or a batch
      // bigger than half of what was synced, is only deleted where an explicit
      // delete left a tombstone. One pending tombstone must not carry the rest.
      const tomb = this.tombs(table)
      const syncedCount = Object.keys(synced).length
      const suspicious = list.length === 0 || (syncedCount > 0 && removed.length * 2 > syncedCount)
      const toDelete = suspicious ? removed.filter((id) => tomb.includes(id)) : removed
      if (suspicious && toDelete.length < removed.length) {
        traceAlways(`skip-delete:${table}:${removed.length - toDelete.length}`)
        // Dropping them from the sync log is what lets the next full pull
        // bring the rows back. A signed-out tab must not rewrite that log.
        if (this.gate()) {
          for (const id of removed) if (!tomb.includes(id)) delete synced[id]
          delete this.meta.lastPull[table]
        }
      }
      // A warranty missing from a tech's device is never a delete (voiding is
      // office-only). The wipe guard above already forgot the non-tombstoned
      // ids and rewound the pull; loop again so this same run downloads them.
      if (!this.canManage && table === 'warranties' && removed.length && toDelete.length < removed.length) this.again = true
      if (toDelete.length) {
        if (!this.gate()) return
        let error: { message?: string } | null = null
        if (!this.canManage && table === 'quotes') {
          error = (await this.db.rpc('tech_delete_quotes', { p_org_id: this.orgId, p_ids: toDelete }).abortSignal(this.limit())).error
        } else if (!this.canManage && table === 'jobs') {
          error = (await this.db.rpc('tech_delete_jobs', { p_org_id: this.orgId, p_ids: toDelete }).abortSignal(this.limit())).error
        } else if (!this.canManage && (table === 'warranties' || table === 'invoices')) {
          // Techs have no warranty or invoice delete path. A record missing
          // here was lost on this device, not deleted. Send nothing — the
          // cleanup below forgets it, and the next pull (rewound to a full
          // one) downloads the server's copy again.
          this.again = true
          delete this.meta.lastPull[table]
        } else {
          error = (await this.db.from(table).update({ deleted: true }).eq('org_id', this.orgId).in('id', toDelete).abortSignal(this.limit())).error
        }
        if (error) throw error
        for (const id of toDelete) {
          // Only forget it if it wasn't brought back (Undo) during the request.
          if (ids.has(id)) continue
          delete synced[id]
          this.forgetRev(table, id)
          const i = tomb.indexOf(id)
          if (i >= 0) tomb.splice(i, 1)
        }
      }
      // A later table can be aborted. Write the rows this table's response
      // already accepted before that next request starts.
      this.saveMeta()
    }

    if (this.canManage) {
      if (!this.gate()) return
      const company = this.companySettings()
      const f = fp(JSON.stringify(company))
      if (f !== this.meta.settings) {
        const { error } = await this.db.from('organizations').update({ settings: company }).eq('id', this.orgId).abortSignal(this.limit())
        if (!this.gate()) return
        if (error) throw error
        this.meta.settings = f
      }
    }
    this.saveMeta()
    // Retry a queued welcome after onboarding. Do not wait for an exact
    // settings fingerprint: a pull can rewrite key order and skip the send.
    if (this.meta.welcomeRetryAt !== undefined && this.meta.welcomeRetryAt <= Date.now()
      && this.s.settings.onboarding?.finished && this.gate()) {
      void this.requestOwnerWelcome()
    }
  }

  // Persist alongside the finish edit so offline completion survives a reload.
  queueOwnerWelcome() {
    this.meta.welcomeRetryAt = 0
    this.saveMeta()
  }

  /** POST the welcome now. Finish calls this after settings have synced. */
  async sendOwnerWelcome() {
    if (!this.s.settings.onboarding?.finished) return
    if (this.meta.welcomeRetryAt === undefined) this.queueOwnerWelcome()
    await this.requestOwnerWelcome()
  }

  private async requestOwnerWelcome() {
    this.meta.welcomeRetryAt = Date.now() + 65_000
    this.saveMeta()
    try {
      const { data } = await this.db.auth.getSession()
      if (!data.session || !this.gate()) return
      const res = await requestOwnerWelcome(this.orgId, data.session.access_token)
      // Keep the retry timer unless the server says the welcome is finished.
      if (!res.done) return
      delete this.meta.welcomeRetryAt
      this.saveMeta()
    } catch (err) {
      console.error('[welcome] owner welcome retry failed', err)
    }
  }

  // ------------------------------------------------------------ helpers

  private list(table: Table) {
    if (table === 'customers') return this.s.customers
    if (table === 'jobs') return this.s.jobs
    if (table === 'invoices') return this.s.invoices
    if (table === 'equipment') return this.s.equipment
    if (table === 'photos') return this.s.photos
    if (table === 'warranties') return this.s.warranties
    return table === 'quotes' ? this.s.quotes : table === 'catalog_items' ? this.s.catalog : this.s.templates
  }

  private revs(table: Table) {
    return ((this.meta.rev ??= {})[table] ??= {})
  }
  private forgetRev(table: Table, id: string) {
    if (!hasRev(table)) return
    delete this.revs(table)[id]
    this.bases.delete(`${table}:${id}`)
    if (this.meta.baseClock?.[table]) delete this.meta.baseClock[table]![id]
    this.clearFieldEdits(table, id)
  }

  private rememberBaseClock(table: Table, id: string, serverAt: string | undefined) {
    if (!serverAt) return
    this.meta.baseClock ??= {}
    ;(this.meta.baseClock[table] ??= {})[id] = { serverAt, seenAt: new Date().toISOString() }
  }

  /**
   * A successful upload is the new merge base. Record the server clock too,
   * or a record created on this device has no clock until a later clean pull.
   * Tech upserts do not return updated_at, so those rows are read back.
   */
  private async rememberUploadedClock(table: Table, row: { id: string, updated_at?: string }) {
    if (row.updated_at) {
      this.rememberBaseClock(table, row.id, row.updated_at)
      return
    }
    try {
      const got = await this.db.from(table).select('updated_at').eq('org_id', this.orgId).eq('id', row.id).abortSignal(this.limit()).maybeSingle()
      const at = (got.data as { updated_at?: string } | null)?.updated_at
      if (at) this.rememberBaseClock(table, row.id, at)
    } catch { /* the next clean pull still sets the clock */ }
  }

  private clearFieldEdits(table: Table, id: string) {
    if (this.meta.fieldEdits?.[table]) delete this.meta.fieldEdits[table]![id]
  }

  /** Drop stamps for fields that now match the server copy kept by the merge. */
  private dropFieldEdits(table: Table, id: string, merged: unknown, server: unknown) {
    const stamps = this.meta.fieldEdits?.[table]?.[id]
    if (!stamps) return
    for (const path of Object.keys(stamps)) {
      if (sameJson(readFieldPath(merged, path), readFieldPath(server, path))) delete stamps[path]
    }
    if (!Object.keys(stamps).length) this.clearFieldEdits(table, id)
  }

  private snapshotFields() {
    for (const table of REV) {
      for (const x of this.list(table) as Item[]) this.snapshotRecord(table, x)
    }
  }

  private snapshotRecord(table: Table, x: Item) {
    const prefix = `${table}:${x.id}:`
    for (const key of [...this.fieldSnap.keys()]) if (key.startsWith(prefix)) this.fieldSnap.delete(key)
    for (const path of changedFieldPaths({}, x)) this.fieldSnap.set(prefix + path, fieldValueKey(readFieldPath(x, path)))
    // Unchanged leaves still need a snapshot, or the next edit looks new.
    this.snapshotLeaves(prefix, x, '')
  }

  private snapshotLeaves(prefix: string, value: unknown, path: string) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!path && (k === 'id' || k === 'updatedAt' || k === 'createdAt' || k === 'number' || k === 'lastSentAt')) continue
        this.snapshotLeaves(prefix, v, path ? `${path}.${k}` : k)
      }
      return
    }
    if (Array.isArray(value) && value.every((row) => row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')) {
      for (const row of value as Array<{ id: string }>) this.snapshotLeaves(prefix, row, `${path}[${row.id}]`)
      return
    }
    if (path) this.fieldSnap.set(prefix + path, fieldValueKey(value))
  }

  /**
   * Stamp a field the first time its value changes in this session.
   * A reload snapshots the already-edited copy, so the original edit time
   * kept in the sync log is not replaced with the reload time.
   */
  private stampFieldEdits() {
    const at = new Date().toISOString()
    for (const table of REV) {
      for (const x of this.list(table) as Item[]) {
        if (!this.isDirty(table, x)) { this.snapshotRecord(table, x); continue }
        const prefix = `${table}:${x.id}:`
        const paths = new Set<string>()
        this.collectPaths(x, '', paths)
        for (const path of paths) {
          const key = prefix + path
          const now = fieldValueKey(readFieldPath(x, path))
          const before = this.fieldSnap.get(key)
          if (before === now) continue
          this.fieldSnap.set(key, now)
          const baseJson = this.bases.get(`${table}:${x.id}`)
          if (baseJson && fieldValueKey(readFieldPath(JSON.parse(baseJson), path)) === now) {
            const stamps = this.meta.fieldEdits?.[table]?.[x.id]
            if (stamps) delete stamps[path]
            continue
          }
          this.meta.fieldEdits ??= {}
          const byId = (this.meta.fieldEdits[table] ??= {})
          ;(byId[x.id] ??= {})[path] = { at, value: now }
        }
      }
    }
  }

  private collectPaths(value: unknown, path: string, out: Set<string>) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!path && (k === 'id' || k === 'updatedAt' || k === 'createdAt' || k === 'number' || k === 'lastSentAt')) continue
        this.collectPaths(v, path ? `${path}.${k}` : k, out)
      }
      return
    }
    if (Array.isArray(value) && value.every((row) => row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string')) {
      for (const row of value as Array<{ id: string }>) this.collectPaths(row, `${path}[${row.id}]`, out)
      return
    }
    if (path) out.add(path)
  }

  /**
   * Put back the offline field values that lost a same-field conflict.
   * The restored edit is stamped now, so a later sync treats it as the newer edit.
   */
  restoreReplacedEdit(table: Table, id: string): boolean {
    try {
      const key = this.metaKey + '.parked'
      const parked = JSON.parse(dget(key) || '[]') as Array<{ table?: string, id?: string, reason?: string, dropped?: string[], values?: Record<string, unknown> }>
      const index = [...parked].map((row, i) => ({ row, i })).reverse().find(({ row }) => row.reason === 'same-field-replaced' && row.table === table && row.id === id)?.i
      if (index == null) return false
      const entry = parked[index]!
      const local = (this.list(table) as Item[]).find((x) => x.id === id)
      if (!local || !entry.dropped?.length) return false
      const at = new Date().toISOString()
      this.meta.fieldEdits ??= {}
      const byId = (this.meta.fieldEdits[table] ??= {})
      const stamps = (byId[id] ??= {})
      for (const path of entry.dropped) {
        const value = entry.values?.[path]
        writeFieldPath(local as never, path, value as never)
        stamps[path] = { at, value: fieldValueKey(value) }
      }
      if ('updatedAt' in local) (local as { updatedAt?: string }).updatedAt = at
      parked.splice(index, 1)
      dset(key, JSON.stringify(parked))
      this.persist()
      void this.run()
      this.notify('Your version was restored.')
      return true
    } catch {
      return false
    }
  }

  /** Keep the replaced offline field values so a same-field loss can be recovered. */
  private parkDroppedFields(table: Table, id: string, local: Item, paths: string[]) {
    try {
      const values: Record<string, unknown> = {}
      for (const path of paths) values[path] = readFieldPath(local, path)
      const key = this.metaKey + '.parked'
      const parked = JSON.parse(dget(key) || '[]') as unknown[]
      parked.push({ table, id, at: new Date().toISOString(), data: local, reason: 'same-field-replaced', dropped: paths, values })
      dset(key, JSON.stringify(parked.slice(-50)))
    } catch { /* storage full: the toast still tells them */ }
  }

  /** Keep a local copy that cannot be merged, so a lost base never overwrites the server. */
  private parkLostBase(table: Table, id: string, local: Item) {
    try {
      const key = this.metaKey + '.parked'
      const parked = JSON.parse(dget(key) || '[]') as unknown[]
      parked.push({ table, id, at: new Date().toISOString(), data: local, reason: 'lost-base' })
      dset(key, JSON.stringify(parked.slice(-50)))
    } catch { /* storage full: the notice still tells them */ }
    this.notify('A change on this device could not be combined with a newer save. The other save was kept, and this device’s copy was set aside.')
  }

  /**
   * Replace a tech-captured copy with the server row. The discarded copy is
   * parked in storage (`<log>.parked`) so it can be recovered; the person is
   * told which record, once per pull (see announceDropped).
   */
  private dropTechCopy(table: 'quotes' | 'jobs' | Table, id: string, local: Item | undefined, deleted: boolean) {
    const ids = this.meta.techCaptured?.[table as 'quotes' | 'jobs']
    const i = ids?.indexOf(id) ?? -1
    if (i >= 0) ids!.splice(i, 1)
    if (table === 'jobs') this.rollbackJobWarranty(id)
    if (!local) return
    try {
      const key = this.metaKey + '.parked'
      const parked = JSON.parse(dget(key) || '[]') as unknown[]
      parked.push({ table, id, at: new Date().toISOString(), data: local })
      dset(key, JSON.stringify(parked.slice(-50)))
    } catch { /* storage full: the toast still tells them */ }
    const q = local as unknown as { number?: number, customer?: { name?: string }, scheduledDate?: string, serviceAddress?: string }
    const who = q.customer?.name?.trim()
    const name = table === 'warranties' ? 'A warranty' : table === 'quotes'
      ? `Quote ${q.number ?? ''}${who ? ` for ${who}` : ''}`.trim()
      : `Job for ${who || q.serviceAddress?.trim() || q.scheduledDate || 'an unnamed customer'}`
    this.dropped.push({ name, deleted })
  }

  private announceDropped() {
    if (!this.dropped.length) return
    const names = this.dropped.map((d) => d.name)
    const shown = names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ')
    const many = names.length > 1
    const allDeleted = this.dropped.every((d) => d.deleted)
    const kept = allDeleted ? `The office deleted ${many ? 'them' : 'it'}.`
      : this.dropped.some((d) => d.deleted) ? 'Office copies were kept; deleted ones were removed.'
        : `The office ${many ? 'copies were' : 'copy was'} kept.`
    this.dropped = []
    this.notify(`Couldn't upload ${names.length > 1 ? 'changes' : 'a change'} from your tech role: ${shown}. ${kept}`)
  }

  private fpOf(x: Item) {
    return fp(JSON.stringify(x))
  }

  private isDirty(table: Table, x: Item) {
    if (table === 'customers' && this.s.draftCustomerIds?.includes(x.id)) return false
    if (this.isTechCaptured(table, x.id, x)) return false
    // Parked owner edit: the sanitized copy here is not an edit (#110).
    if (!this.canManage && this.meta.ownerHeld?.[table as 'jobs' | 'invoices']?.includes(x.id)) return false
    return this.meta.synced[table][x.id] !== this.fpOf(x)
  }

  /** Server invoice copy from the stored base, or from the latest tech pull. */
  private invoiceServerCopy(id: string): Invoice | null {
    const raw = this.bases.get(`invoices:${id}`)
    if (raw) return JSON.parse(raw) as Invoice
    return this.pulledInvoices.get(id) ?? null
  }

  private paymentKnown(payment: { id?: string, at?: string, method?: string, amount?: number }, known: Array<{ id?: string, at?: string, method?: string, amount?: number }>) {
    return known.some((p) => (payment.id && p.id && payment.id === p.id) || (payment.at === p.at && payment.method === p.method && payment.amount === p.amount))
  }

  /** True when this tech copy has a payment the last server copy does not. */
  private techInvoiceAddsPayment(id: string, local: Invoice) {
    const server = this.invoiceServerCopy(id)
    // No server copy yet: any local payment might still be waiting to upload.
    if (!server) return paymentsOf(local).length > 0
    const before = paymentsOf(server)
    return paymentsOf(local).some((p) => !this.paymentKnown(p, before))
  }

  /**
   * Forget a tech invoice edit that is not a payment, and restore the server copy.
   * Returns true when the local invoice changed since `snapshot` and must stay.
   */
  private dropTechInvoiceNoise(id: string, snapshot?: Invoice) {
    const local = this.s.invoices.find((inv) => inv.id === id)
    // A payment recorded while this upload was in flight must stay.
    if (local && snapshot && this.fpOf(local) !== this.fpOf(snapshot)) return true
    if (local && this.techInvoiceAddsPayment(id, local)) return true
    const server = this.invoiceServerCopy(id)
    if (local && server) {
      if (!this.bases.has(`invoices:${id}`)) this.bases.set(`invoices:${id}`, JSON.stringify(server))
      reconcile(local as unknown as Record<string, unknown>, server as unknown as Record<string, unknown>)
    }
    if (local) this.meta.synced.invoices[id] = this.fpOf(local)
    const key = `invoices:${id}`
    if (this.meta.refusedRows?.[key]) delete this.meta.refusedRows[key]
    this.missingUploads.delete(key)
    return false
  }

  /**
   * Drop a tech invoice refusal only after the server says that invoice is
   * gone: soft-deleted, or not returned because it was deleted or reassigned.
   * A failed or offline check keeps the refusal and any queued payment.
   */
  private async dropGoneTechInvoiceRefusals() {
    if (this.canManage) return
    const ids = Object.keys(this.meta.refusedRows ?? {})
      .filter((key) => key.startsWith('invoices:'))
      .map((key) => key.slice('invoices:'.length))
    if (!ids.length) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return

    const gone = new Set<string>()
    const unknown: string[] = []
    for (const id of ids) {
      // Only this pull counts. An older cached copy can outlive a deletion
      // that an incremental pull did not return.
      if (this.pullLiveInvoices.has(id)) continue
      if (this.pulledDeletedInvoices.has(id)) gone.add(id)
      else unknown.push(id)
    }

    if (unknown.length) {
      let result: { data: unknown, error: { message?: string } | null }
      try {
        result = await this.db.rpc('tech_invoice_rows', { p_org_id: this.orgId, p_since: null }).abortSignal(this.limit())
      } catch {
        return
      }
      if (!this.gate() || result.error) return
      const rows = (result.data ?? []) as Array<{ id: string, deleted?: boolean }>
      // The tech invoice list stops at 1000. A full page cannot prove a
      // missing id is gone, so those refusals stay.
      const complete = rows.length < 1000
      const byId = new Map(rows.map((row) => [row.id, row]))
      for (const id of unknown) {
        const row = byId.get(id)
        if (row?.deleted) gone.add(id)
        else if (!row && complete) gone.add(id)
      }
    }

    if (!gone.size) return
    for (const id of gone) this.dropGoneTechInvoice(id)
    this.remember('invoices')
    this.saveMeta()
  }

  /** The office removed this invoice, or this tech can no longer see it. */
  private dropGoneTechInvoice(id: string) {
    const i = this.s.invoices.findIndex((inv) => inv.id === id)
    if (i >= 0) this.s.invoices.splice(i, 1)
    delete this.meta.synced.invoices[id]
    this.pulledInvoices.delete(id)
    this.pulledDeletedInvoices.delete(id)
    this.forgetRev('invoices', id)
    const key = `invoices:${id}`
    if (this.meta.refusedRows?.[key]) delete this.meta.refusedRows[key]
    this.missingUploads.delete(key)
  }

  /**
   * An earlier build uploaded a tech invoice view and kept the 403 as
   * "1 change not saved: no permission. Ask the office." Clear that mark
   * when this invoice has no payment the server copy lacks. A stored base
   * is not required: a clean invoice was often never saved with one.
   */
  private clearStaleTechInvoiceRefusals() {
    if (this.canManage) return false
    let changed = false
    for (const key of Object.keys(this.meta.refusedRows ?? {})) {
      if (!key.startsWith('invoices:')) continue
      const id = key.slice('invoices:'.length)
      const local = this.s.invoices.find((inv) => inv.id === id)
      if (!local) continue
      // A payment the server does not have stays, including one already refused.
      if (this.techInvoiceAddsPayment(id, local)) continue
      this.dropTechInvoiceNoise(id)
      changed = true
    }
    return changed
  }

  /**
   * Warranty ids the server refused on a new record, while the job is still
   * the version that was refused. A later edit (completed, reassigned) drops
   * the mark so a valid record can be created.
   */
  refusedWarrantyIds(): Set<string> {
    const book = this.meta.refusedWarranties
    const out = new Set<string>()
    if (!book) return out
    let changed = false
    for (const id of Object.keys(book)) {
      if (this.warrantyStillRefused(id)) out.add(id)
      else changed = true
    }
    if (changed) this.saveMeta()
    return out
  }

  /** True while this id is still the refused version of its job. */
  private warrantyStillRefused(id: string): boolean {
    const mark = this.meta.refusedWarranties?.[id]
    if (!mark) return false
    // The office removed it: a job edit does not make a rebuild valid.
    if (mark.gone) return true
    const job = this.s.jobs.find((j) => warrantyIdForJob(j.id) === id)
    if (job && job.updatedAt !== mark.jobUpdatedAt) {
      delete this.meta.refusedWarranties![id]
      return false
    }
    return true
  }

  private tellExistingRefusal(id: string, notes: Array<string | undefined>) {
    if (this.toldExistingRefusal.has(id)) return
    this.toldExistingRefusal.add(id)
    const kept = notes.filter(Boolean)
    this.notice(kept.length
      ? `A warranty change was not saved. Your claim note will upload again: ${kept.join('; ')}`
      : 'A warranty change was not saved.')
  }

  private rememberRefused(id: string, jobId: string, quiet = false, gone = false) {
    const job = this.s.jobs.find((j) => j.id === jobId) ?? this.s.jobs.find((j) => warrantyIdForJob(j.id) === id)
    const jobUpdatedAt = job?.updatedAt ?? ''
    const book = (this.meta.refusedWarranties ??= {})
    const prev = book[id]
    // A gone mark is sticky: only a live office row (merge) clears it.
    const keepGone = gone || !!prev?.gone
    if (prev?.noticed && prev.jobUpdatedAt === jobUpdatedAt && !!prev.gone === keepGone) return
    book[id] = keepGone ? { jobUpdatedAt, noticed: true, gone: true } : { jobUpdatedAt, noticed: true }
    if (quiet) return
    this.notice('A warranty change was not saved. It will be tried again if that job is updated.')
  }

  /**
   * The office's row for one warranty. 'gone' means the server answered and
   * has no live row (missing or soft-deleted). 'failed' means we could not
   * find out (offline, fetch error, or the run was stopped).
   */
  private async pullOneWarranty(id: string): Promise<WarrantyRecord | 'gone' | 'failed'> {
    let result
    try {
      result = await this.db.from('warranties').select('*').eq('org_id', this.orgId).eq('id', id).abortSignal(this.limit())
    } catch {
      return 'failed'
    }
    if (!this.gate() || result.error) return 'failed'
    const row = ((result.data ?? []) as { id: string, deleted?: boolean, data?: WarrantyRecord, rev?: number }[])
      .find((r) => r.id === id && !r.deleted && r.data)
    if (!row?.data) return 'gone'
    if (row.rev != null) this.revs('warranties')[id] = row.rev
    const copy = { ...row.data, id } as WarrantyRecord
    this.bases.set(`warranties:${id}`, JSON.stringify(copy))
    return copy
  }

  /** The server said this warranty is deleted (WD410): same outcome as a one-row pull that finds nothing. */
  private markWarrantyGone(id: string) {
    const local = this.s.warranties.find((w) => w.id === id)
    if (local) this.dropGoneWarranty(id, local)
    else this.rememberRefused(id, '', true, true)
  }

  /** The office removed this warranty: drop it here and never rebuild it. */
  private dropGoneWarranty(id: string, local: WarrantyRecord) {
    // The office removed this warranty. Drop the refused write and its base so
    // it stops retrying. Remember the id (permanently) so the backfill does not
    // rebuild it from the completed job and upload it again. Park the tech's
    // claim notes and name them in the notice.
    const list = this.s.warranties
    const notes = (local.claims ?? []).map((c) => c.note).filter(Boolean)
    try {
      const key = this.metaKey + '.parked'
      const parked = JSON.parse(dget(key) || '[]') as unknown[]
      parked.push({ table: 'warranties', id, at: new Date().toISOString(), data: JSON.parse(JSON.stringify(local)) })
      dset(key, JSON.stringify(parked.slice(-50)))
    } catch { /* storage full: the notice still names the notes */ }
    const jobId = local.jobId ?? ''
    const i = list.findIndex((w) => w.id === id)
    if (i >= 0) list.splice(i, 1)
    delete this.meta.synced.warranties[id]
    this.forgetRev('warranties', id)
    this.bases.delete(`warranties:${id}`)
    this.rememberRefused(id, jobId, true, true)
    // Sticky, raised here (not by the warranty page) so the route change to
    // "not found" cannot swallow it, and a timed toast cannot expire unseen.
    const who = local.customer?.name?.trim()
    this.notify('A warranty change was not saved because the warranty'
      + (who ? ` for ${who}` : '') + ' was removed in the office.'
      + (notes.length ? ` Your claim note was saved on this device only: ${notes.join('; ')}` : ''), true)
  }

  /**
   * A tech write the server refused. An existing record keeps the office
   * copy plus any claim the tech just wrote, without the visit link and
   * resolution fields a tech may not set. That claim uploads on the next run.
   * If there is no such claim, the office copy is marked synced now. If the
   * office copy cannot be fetched, the record stays unsynced and the next
   * run tries again. A new record is dropped and not rebuilt until
   * the job changes. The rest of the warranties table is not re-downloaded.
   */
  private async holdRefusedWarranty(id: string) {
    if (!this.gate()) return
    const list = this.s.warranties
    const local = list.find((w) => w.id === id)
    // A permanent gone mark means the office removed it: no one-row pull
    // and no plain-mark path, whether or not we have a base for it.
    if (local && this.meta.refusedWarranties?.[id]?.gone) {
      this.dropGoneWarranty(id, local)
      return
    }
    const known = this.bases.has(`warranties:${id}`) || this.meta.synced.warranties[id] !== undefined
    if (known && local) {
      ;(this.meta.heldWarranties ??= {})[id] = true
      const pulled = await this.pullOneWarranty(id)
      if (!this.gate()) return
      if (pulled === 'gone') {
        this.dropGoneWarranty(id, local)
        return
      }
      // No fallback to a saved base: it can be days old.
      const office = pulled === 'failed' ? undefined : pulled
      if (office) {
        const have = new Set((office.claims ?? []).map((c) => c.id))
        const extra = (local.claims ?? [])
          .filter((c) => c.id && !have.has(c.id))
          .map(claimTechMayRetry)
        const next: WarrantyRecord = { ...office, id, claims: [...(office.claims ?? []), ...extra] }
        reconcile(local as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>)
        if (!extra.length) this.meta.synced.warranties[id] = this.fpOf(local)
        this.tellExistingRefusal(id, extra.map((c) => c.note))
        return
      }
      // The office row could not be fetched (offline, or a gate change).
      // Don't drop the record, and don't mark the refused copy as synced: it
      // would look saved on this device. Leave it unsynced. The next run
      // uploads it, the server refuses it again, and the one-row pull is
      // tried again. lastPull stays as it is, so a failed fetch does not make
      // every run download the whole warranties table.
      this.tellExistingRefusal(id, [])
      return
    }
    const jobId = local?.jobId ?? ''
    const i = list.findIndex((w) => w.id === id)
    if (i >= 0) list.splice(i, 1)
    delete this.meta.synced.warranties[id]
    this.forgetRev('warranties', id)
    this.bases.delete(`warranties:${id}`)
    this.rememberRefused(id, jobId)
  }

  /**
   * Undo what completing a job locally generated: its never-uploaded warranty,
   * and the supersede marks it put on older coverage.
   */
  private rollbackJobWarranty(id: string) {
    const wid = warrantyIdForJob(id)
    const list = this.s.warranties
    const wi = list.findIndex((w) => w.id === wid)
    if (wi >= 0 && this.meta.synced.warranties[wid] === undefined) {
      list.splice(wi, 1)
      this.forgetRev('warranties', wid)
      this.bases.delete(`warranties:${wid}`)
      this.remember('warranties')
    }
    for (const w of list) {
      for (const c of w.components ?? []) {
        if (c.supersededByJobId === id) {
          delete c.supersededAt
          delete c.supersededByJobId
        }
      }
    }
  }

  /**
   * A tech job write the server refused for permission (42501): the job is
   * not, or is no longer, this tech's to see. Techs have no SELECT on jobs,
   * so there is no server copy to roll back to: the job is removed from this
   * device. It is not tombstoned (remember() keeps changed() from queuing
   * tech_delete_jobs), so a job the office reassigns back downloads again.
   * The job's never-uploaded warranty is removed so tech_upsert_warranty is
   * never called for it, and the tech is told once.
   */
  private async holdRefusedJob(id: string) {
    if (!this.gate()) return
    // A crew change the server refused is not a reassignment. If this tech
    // can still read the job, put the saved crew back and say why.
    let server: { id: string, data: Job, deleted?: boolean, rev?: number } | undefined
    if (typeof this.db.rpc === 'function') {
      const pulled = await this.db.rpc('tech_job_rows', { p_org_id: this.orgId, p_since: null }).abortSignal(this.limit())
      server = ((pulled.data ?? []) as Array<{ id: string, data: Job, deleted?: boolean, rev?: number }>)
        .find((row) => row.id === id && !row.deleted)
    }
    const local = this.s.jobs.find((j) => j.id === id)
    if (server && local) {
      const restored = { ...server.data, id }
      reconcile(local as unknown as Record<string, unknown>, restored as unknown as Record<string, unknown>)
      if (server.rev != null) this.revs('jobs')[id] = server.rev
      this.bases.set(`jobs:${id}`, JSON.stringify(restored))
      this.meta.synced.jobs[id] = this.fpOf(local)
      this.remember('jobs')
      this.refreshPending()
      if (!this.toldJobRefusal.has(id)) {
        this.toldJobRefusal.add(id)
        this.notice(TECH_CREW_LOCKED)
      }
      return
    }
    const jobs = this.s.jobs
    const i = jobs.findIndex((j) => j.id === id)
    if (i >= 0) jobs.splice(i, 1)
    delete this.meta.synced.jobs[id]
    this.forgetRev('jobs', id)
    this.bases.delete(`jobs:${id}`)
    this.remember('jobs')
    this.rollbackJobWarranty(id)
    // The job is gone from this device, so a refusal mark on its warranty
    // would hold the chip up with nothing the tech can do.
    // A "gone" mark stays: the office removed that warranty, and it must not
    // be rebuilt if the job comes back (#200).
    const wmark = this.meta.refusedWarranties?.[warrantyIdForJob(id)]
    if (wmark && !wmark.gone) delete this.meta.refusedWarranties![warrantyIdForJob(id)]
    // Remembered so the chip says "needs attention" after the job is gone (#204).
    ;(this.meta.refusedJobs ??= {})[id] = { at: new Date().toISOString() }
    this.refreshPending()
    if (!this.toldJobRefusal.has(id)) {
      this.toldJobRefusal.add(id)
      this.notice("Job reassigned. Your offline changes weren't saved.")
    }
  }

  hasRefusedJobs() { return Object.keys(this.meta.refusedJobs ?? {}).length > 0 || Object.values(this.meta.refusedRows ?? {}).some((m) => !m.dismissed) }

  /** True while this row is still the version the server permanently rejected. */
  private rowRefused(table: Table, x: Item) {
    const mark = this.meta.refusedRows?.[`${table}:${x.id}`]
    return !!mark && mark.fp === this.fpOf(x)
  }

  /** Stop retrying a row the server accepted but did not return. */
  private rowStuck(table: Table, x: Item) {
    return this.stuckRows.get(`${table}:${x.id}`) === this.fpOf(x)
  }

  /** Stop retrying a row the server accepted but did not return. */
  private holdStuckRow(table: Table, id: string, sent: Item) {
    const key = `${table}:${id}`
    if (this.stuckRows.has(key)) return
    this.stuckRows.set(key, this.fpOf(sent))
    this.notice("A change couldn't be confirmed by the server. It is kept on this device.")
  }

  /** Hold a permanently rejected row on this device and tell the person once. */
  private holdRefusedRow(table: Table, id: string, sent: Item) {
    const key = `${table}:${id}`
    const first = !this.meta.refusedRows?.[key]
    ;(this.meta.refusedRows ??= {})[key] = { fp: this.fpOf(sent), at: new Date().toISOString() }
    if (first) this.notice("A change couldn't be saved to the server. It is kept on this device.")
  }

  /** The person dismissed the "needs attention" note for refused jobs (Settings). */
  dismissRefusedJobs() {
    for (const m of Object.values(this.meta.refusedRows ?? {})) m.dismissed = true
    if (!Object.keys(this.meta.refusedJobs ?? {}).length) { this.saveMeta(); this.refreshPending(); return }
    delete this.meta.refusedJobs
    this.saveMeta()
    this.refreshPending()
  }

  /** Set pending, and how many of those the server refused (#196). */
  private refreshPending() {
    this.status.settingsPending = this.settingsDirty()
    this.status.pending = this.countDirty() + Number(this.status.settingsPending)
    this.pruneRefused()
    this.status.refused = this.countRefused()
    this.status.refusedItems = this.listRefused()
    for (const [key, held] of this.stuckRows) {
      const i = key.indexOf(':')
      const table = key.slice(0, i) as Table
      const row = (this.list(table) as Item[]).find((x) => x.id === key.slice(i + 1))
      if (!row || this.fpOf(row) !== held) this.stuckRows.delete(key)
    }
    this.status.stuck = this.stuckRows.size
  }

  /**
   * Refused changes the device is holding back. A refused new record was
   * dropped from the list (not in `pending`), but the tech still needs to
   * know, while its job is still on this device. A refused existing record
   * counts while it is still dirty. No side effects: stale marks are pruned
   * in pruneRefused.
   */
  private countRefused() {
    // pruneRefused has already dropped job marks whose job is back.
    let n = Object.keys(this.meta.refusedJobs ?? {}).length
    for (const m of Object.values(this.meta.refusedRows ?? {})) if (!m.dismissed) n++
    for (const [id, mark] of Object.entries(this.meta.refusedWarranties ?? {})) {
      const job = this.s.jobs.find((j) => warrantyIdForJob(j.id) === id)
      // A "gone" mark is permanent and needs nothing from the tech: the office
      // removed that warranty, so it never holds the chip up.
      if (mark.gone) continue
      if (job && job.updatedAt === mark.jobUpdatedAt) n++
    }
    for (const id of Object.keys(this.meta.heldWarranties ?? {})) {
      if (this.meta.refusedWarranties?.[id]?.gone) continue
      const w = this.s.warranties.find((x) => x.id === id)
      if (w && this.isDirty('warranties', w)) n++
    }
    return n
  }

  /** The refused items behind the Settings "not saved" count. */
  private listRefused() {
    const items: Array<{ kind: string, id: string, op: string, reason: string, label: string }> = []
    for (const id of Object.keys(this.meta.refusedJobs ?? {})) {
      items.push({ kind: 'job', id, op: 'update', reason: 'no permission', label: 'Job change was not saved' })
    }
    for (const [key, mark] of Object.entries(this.meta.refusedRows ?? {})) {
      if (mark.dismissed) continue
      const i = key.indexOf(':')
      const kind = key.slice(0, i)
      const id = key.slice(i + 1)
      const invoice = kind === 'invoices' ? this.s.invoices.find((inv) => inv.id === id) : undefined
      const payment = !!invoice && this.techInvoiceAddsPayment(id, invoice)
      items.push({
        kind,
        id,
        op: payment ? 'payment' : 'update',
        reason: 'no permission',
        label: kind === 'invoices'
          ? (payment ? 'Invoice payment was not saved' : 'Invoice change was not saved')
          : `${kind.replace(/_/g, ' ')} change was not saved`,
      })
    }
    for (const [id, mark] of Object.entries(this.meta.refusedWarranties ?? {})) {
      if (mark.gone) continue
      const job = this.s.jobs.find((j) => warrantyIdForJob(j.id) === id)
      if (job && job.updatedAt === mark.jobUpdatedAt) {
        items.push({ kind: 'warranty', id, op: 'create', reason: 'no permission', label: 'Warranty was not saved' })
      }
    }
    for (const id of Object.keys(this.meta.heldWarranties ?? {})) {
      if (this.meta.refusedWarranties?.[id]?.gone) continue
      const w = this.s.warranties.find((x) => x.id === id)
      if (w && this.isDirty('warranties', w)) {
        items.push({ kind: 'warranty', id, op: 'update', reason: 'no permission', label: 'Warranty change was not saved' })
      }
    }
    return items
  }

  /** Drop marks for changed jobs, and held ids that are no longer dirty. */
  private pruneRefused() {
    this.refusedWarrantyIds()
    let changed = false
    if (this.meta.ownerRestored?.length) {
      const keep = this.meta.ownerRestored.filter((id) => {
        const j = this.s.jobs.find((x) => x.id === id)
        return !!j && this.meta.synced.jobs[id] !== this.fpOf(j)
      })
      if (keep.length !== this.meta.ownerRestored.length) { this.meta.ownerRestored = keep; changed = true }
    }
    if (this.clearStaleTechInvoiceRefusals()) changed = true
    // A rejected row that was edited, deleted or uploaded is no longer held.
    for (const key of Object.keys(this.meta.refusedRows ?? {})) {
      const i = key.indexOf(':')
      const table = key.slice(0, i) as Table
      const row = (this.list(table) as Item[]).find((x) => x.id === key.slice(i + 1))
      if (!row || !this.isDirty(table, row) || !this.rowRefused(table, row)) { delete this.meta.refusedRows![key]; changed = true }
    }
    for (const id of Object.keys(this.meta.refusedJobs ?? {})) {
      // The office gave the job back: a pull put it on this device again.
      if (this.s.jobs.some((j) => j.id === id)) { delete this.meta.refusedJobs![id]; changed = true }
    }
    const held = this.meta.heldWarranties
    if (!held) { if (changed) this.saveMeta(); return }
    for (const id of Object.keys(held)) {
      const w = this.s.warranties.find((x) => x.id === id)
      if (!(w && this.isDirty('warranties', w))) { delete held[id]; changed = true }
    }
    if (changed) this.saveMeta()
  }

  private countDirty() {
    let n = 0
    for (const table of ALL) {
      if (managerOnly(table) && !this.canManage) continue
      const list = this.list(table) as Item[]
      n += list.filter((x) => this.isDirty(table, x) && !this.rowRefused(table, x) && !this.rowStuck(table, x)).length
      const ids = new Set(list.map((x) => x.id))
      n += Object.keys(this.meta.synced[table]).filter((id) => !ids.has(id)).length
    }
    return n
  }

  /** Dirty rows the next push can still send. Held warranties and refused rows wait. */
  private hasUploadablePending(): boolean {
    if (this.settingsDirty()) return true
    for (const table of ALL) {
      if (managerOnly(table) && !this.canManage) continue
      if (this.meta.refresh?.includes(table)) continue
      const list = this.list(table) as Item[]
      for (const x of list) {
        if (!this.isDirty(table, x) || this.rowRefused(table, x) || this.rowStuck(table, x)) continue
        if (table === 'warranties' && this.meta.heldWarranties?.[x.id]) continue
        return true
      }
      const ids = new Set(list.map((x) => x.id))
      if (Object.keys(this.meta.synced[table]).some((id) => !ids.has(id))) return true
    }
    return false
  }

  private settingsDirty() {
    // Before the initial pull there is no baseline to compare defaults against.
    return this.canManage && (!!this.meta.settings || !!this.s.settings.logo) && fp(JSON.stringify(this.companySettings())) !== this.meta.settings
  }

  private companySettings() {
    const c: Partial<Settings> = { ...toRaw(this.s.settings) }
    for (const k of DEVICE_ONLY) delete c[k]
    // Persist only a trimmed https:// link. Empty clears it. Invalid values
    // never leave this device, even if a stale local copy still holds one.
    if ('financingApplicationUrl' in c) {
      c.financingApplicationUrl = normalizeFinancingApplicationUrl(c.financingApplicationUrl)
    }
    return c
  }

  private readMeta(): Meta {
    try {
      const m = JSON.parse(dget(this.metaKey) || 'null')
      if (m?.synced) {
        // Devices that synced before customers existed: start customers fresh.
        if (!m.synced.customers) { m.synced.customers = {}; delete m.lastPull.customers }
        // Devices that synced before these existed: start them fresh.
        for (const t of ['jobs', 'invoices', 'equipment', 'photos', 'warranties'] as const) if (!m.synced[t]) { m.synced[t] = {}; delete m.lastPull[t] }
        // Devices that synced before revisions: download quotes, jobs and
        // invoices once more to learn each one's revision.
        if (!m.rev) { m.rev = {}; for (const t of REV) delete m.lastPull[t] }
        // Devices that synced warranties before warranties had revisions:
        // download them once more to learn each one's revision.
        if (m.rev && !('warranties' in m.rev)) { m.rev.warranties = {}; delete m.lastPull.warranties }
        if (!m.base) m.base = {}
        return m
      }
    } catch { /* fall through */ }
    return { first: true, lastPull: {}, rev: {}, base: {}, synced: { quotes: {}, customers: {}, catalog_items: {}, templates: {}, jobs: {}, invoices: {}, equipment: {}, photos: {}, warranties: {} }, settings: '' }
  }

  /**
   * A write to the device failed: localStorage threw (full or blocked), or an
   * IndexedDB commit failed after the edit was queued. Tell the person once.
   */
  storageFailed(e: unknown) {
    if (this.saveFailed) return
    this.saveFailed = true
    // Sticky: the person must keep the app open, so the message stays until dismissed.
    this.notify(
      isQuotaError(e)
        ? 'Phone storage is full. Keep the app open until this change uploads, or it could be lost.'
        : "Couldn't save this change on the phone. Keep the app open until it uploads, or it could be lost.",
      true,
    )
  }

  /** A queued write reached the device after a failure: the next failure may notify again. */
  storageOk() { this.saveFailed = false }

  private saveMeta() {
    // stop() does not cancel the request on browsers without AbortSignal.any
    // (Safari before 17.4). The run can still reach here; writing the log
    // after this tab was told to stop puts a stale log under the new holder's
    // lists. Same after a sign-out wipe.
    if (!this.logWritable()) return
    // Data first, then the log that describes it, in the same turn. Two ways
    // they can disagree, and both lose data: the log ahead of the lists looks
    // like deletions; lists from this tab under a log another tab just wrote
    // look like edits, so a reload uploads records this device never changed
    // (a customer's notes wiped by a quote sync). Callers must not write a
    // list without coming through here.
    try {
      this.flush()
      // stop() or a lost lock can land while flush() is writing. Check again
      // immediately before the log, or a stale log lands under the new holder.
      if (!this.logWritable()) return
      dset(this.metaKey, JSON.stringify({ ...this.meta, base: this.dirtyBases() }))
      this.saveFailed = false
      // Start the IndexedDB commit in this turn. A write that only begins in
      // pagehide is dropped when Chromium unloads the document (Save, then
      // history.back() after a full load of the edit page).
      void flushLocalDb()
    } catch (e) {
      // Storage is full (QuotaExceededError) or blocked. Nothing here may
      // throw into the caller: the edit stays in memory, still counts as
      // pending, and uploads on the next run. The old log stays as it was, so
      // a reload sees the edited lists as unsynced edits, never as deletions.
      // Only a real quota error says storage is full. Any other failure gets
      // its own accurate notice: it is never silent, because the edit lives
      // only in memory until it uploads.
      this.storageFailed(e)
      // Breadcrumb so QA can confirm the cause: error name, message, and how
      // much localStorage holds (keys + values, 2 bytes per UTF-16 unit).
      const err = e as { name?: unknown, message?: unknown } | null
      let bytes = -1
      try {
        bytes = 0
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i)
          if (k != null) bytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2
        }
      } catch { /* size unknown */ }
      console.warn('sync log not saved', { name: err?.name, message: err?.message, localStorageBytes: bytes }, e)
    }
  }

  /**
   * Merge bases worth keeping across a restart: only records with edits that
   * have not uploaded yet (and pending deletes). For a clean record mine
   * equals base, so a merge takes the server copy anyway. All bases stay in
   * memory; this only trims what is written to storage.
   */
  private dirtyBases(): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {}
    for (const [table, byId] of Object.entries(this.meta.base ?? {}) as Array<[Table, Record<string, string>]>) {
      const synced = this.meta.synced[table]
      if (!synced) continue
      const local = new Map((this.list(table) as Item[]).map((x) => [x.id, x]))
      for (const [id, json] of Object.entries(byId)) {
        const x = local.get(id)
        // Missing locally but still in synced: a delete waiting to upload.
        const dirty = x ? synced[id] !== this.fpOf(x) : synced[id] !== undefined
        if (dirty) (out[table] ??= {})[id] = json
      }
    }
    return out
  }
}
