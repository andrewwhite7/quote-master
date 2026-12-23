// Bulk offline data lives in IndexedDB, not localStorage (#208).
//
// localStorage holds about 5 MB per site. A company with years of jobs,
// customers and warranties, plus the sync log (which carries full record JSON
// for every unsynced edit), outgrows that, and then local saves fail. This
// module keeps the lists, the sync log and the parked copies in one IndexedDB
// store, under the same keys as before (`qm.<org>.<user>.<name>`), and leaves
// the small flags (`sync.at`, `syncedFor`, `ownerHold`, tab lock, and the
// `.idb` marker) in localStorage where they can be read synchronously.
//
// The app reads and writes synchronously. So the active person's keys are
// loaded into memory once (activateUser), reads come from memory, and writes
// are queued and committed to IndexedDB in one transaction after a short
// delay (write-behind). Lists and the sync log written in the same turn
// always land in the same transaction, so a crash can never leave the log
// ahead of the lists. The queue is flushed on hide, pagehide, tab handoff and
// sign-out (flushLocalDb). A write that only starts in pagehide does not
// survive a document unload in Chromium, so a save that then navigates away
// must await flushLocalDb first.
//
// Where IndexedDB cannot be used and this person has not been moved yet, every
// call falls through to localStorage, exactly as before.

/** Names (after `qm.<org>.<user>.`) that live in IndexedDB once a person is moved. */
export const DATA_NAMES = [
  'quotes', 'activity', 'customers', 'templates', 'catalog', 'jobs', 'invoices', 'equipment', 'photos', 'warranties', 'settings',
  'sync', 'sync.parked',
] as const

const DB_NAME = 'qm-data'
const STORE = 'kv'
const RETRY_MS = 5000

let dbp: Promise<IDBDatabase> | null = null
/** The open connection once known, so a flush can start its transaction in the same turn. */
let dbSync: IDBDatabase | null = null
/** Async chain items (open-then-commit) that have not created their transaction yet. */
let notStarted = 0
/** `qm.<org>.<user>.` of the person whose data is loaded, or '' while localStorage is used. */
let activePrefix = ''
const cache = new Map<string, string>()
/** Writes not yet committed. null is a delete. */
const pending = new Map<string, string | null>()
let timer: ReturnType<typeof setTimeout> | undefined
let chain: Promise<void> = Promise.resolve()
let failing = false
let onFail: ((e: unknown) => void) | null = null
let onOk: (() => void) | null = null

export const idbFlagKey = (org: string, user: string) => `qm.${org}.${user}.idb`
const prefixOf = (org: string, user: string) => `qm.${org}.${user}.`

export function idbSupported(): boolean {
  try { return typeof indexedDB !== 'undefined' && !!indexedDB } catch { return false }
}

function openDb(): Promise<IDBDatabase> {
  if (dbp) return dbp
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest
    try { req = indexedDB.open(DB_NAME, 1) } catch (e) { reject(e); return }
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE) }
    req.onsuccess = () => {
      const db = req.result
      // Another tab upgrading or the browser reclaiming the file: reopen next time.
      db.onversionchange = () => { db.close(); if (dbp === p) { dbp = null; dbSync = null } }
      db.onclose = () => { if (dbp === p) { dbp = null; dbSync = null } }
      dbSync = db
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
    req.onblocked = () => reject(new Error('IndexedDB open blocked'))
  })
  dbp = p
  p.catch(() => { if (dbp === p) dbp = null })
  return p
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

const reqP = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  r.onsuccess = () => resolve(r.result)
  r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'))
})

const rangeOf = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '￿')

async function readPrefix(db: IDBDatabase, prefix: string): Promise<Map<string, string>> {
  const tx = db.transaction(STORE, 'readonly')
  const store = tx.objectStore(STORE)
  const range = rangeOf(prefix)
  const [keys, values] = await Promise.all([reqP(store.getAllKeys(range)), reqP(store.getAll(range))])
  const out = new Map<string, string>()
  keys.forEach((k, i) => out.set(String(k), values[i] as string))
  return out
}

export interface MigrateOptions {
  /** Test seam: called after each step. Throwing simulates a crash right there. */
  hook?: (stage: 'written' | 'verified' | 'flagged' | 'deleting') => void
}

/**
 * Move one person's data from localStorage to IndexedDB. Safe to interrupt:
 * write the new copy, read it back and compare, set the marker, and only then
 * delete the old keys. Until the marker is set, localStorage stays the truth
 * and a restart simply runs this again (the write replaces the person's rows).
 */
export async function migrateUser(org: string, user: string, opts: MigrateOptions = {}): Promise<void> {
  const prefix = prefixOf(org, user)
  const flag = idbFlagKey(org, user)
  const db = await openDb()
  const old = new Map<string, string>()
  for (const name of DATA_NAMES) {
    const v = localStorage.getItem(prefix + name)
    if (v !== null) old.set(prefix + name, v)
  }
  if (localStorage.getItem(flag) !== '1') {
    // 1. Write: replace whatever an earlier interrupted attempt left.
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    store.delete(rangeOf(prefix))
    for (const [k, v] of old) store.put(v, k)
    await done(tx)
    opts.hook?.('written')
    // 2. Verify: every key reads back identical, and nothing extra is there.
    const back = await readPrefix(db, prefix)
    if (back.size !== old.size) throw new Error('Moving saved data: key count differs')
    for (const [k, v] of old) if (back.get(k) !== v) throw new Error(`Moving saved data: ${k} differs`)
    opts.hook?.('verified')
    // 3. Marker. From here IndexedDB is the truth for this person.
    localStorage.setItem(flag, '1')
    opts.hook?.('flagged')
  }
  // 4. Delete the old copy (also finishes a delete a crash cut short).
  opts.hook?.('deleting')
  for (const k of old.keys()) localStorage.removeItem(k)
}

/**
 * Make this person's data ready: move it over if this is the first start,
 * then load it into memory. Returns true when IndexedDB is in use. Returns
 * false (localStorage, as before) only when IndexedDB is unavailable and this
 * person has not been moved. A person already moved whose data cannot be
 * opened throws: showing an empty app over data that exists would be worse.
 */
export async function activateUser(org: string, user: string, opts: MigrateOptions = {}): Promise<boolean> {
  // Queued commits and sign-out wipes from the previous person must be on disk
  // before this person's rows are opened or migrated, or a late wipe could hit them.
  await flushLocalDb()
  deactivateLocalDb()
  const prefix = prefixOf(org, user)
  const moved = localStorage.getItem(idbFlagKey(org, user)) === '1'
  if (!idbSupported()) {
    if (moved) throw new Error('This device\'s saved data needs IndexedDB, which is not available')
    return false
  }
  try {
    await migrateUser(org, user, opts)
    const rows = await readPrefix(await openDb(), prefix)
    cache.clear()
    for (const [k, v] of rows) cache.set(k, v)
    activePrefix = prefix
    return true
  } catch (e) {
    cache.clear()
    activePrefix = ''
    // Re-read the marker: migrateUser may have set it just before the failure,
    // and the old keys may already be gone. A flagged person must never fall back.
    if (moved || localStorage.getItem(idbFlagKey(org, user)) === '1') throw e
    console.warn('Could not move saved data to IndexedDB; using localStorage', e)
    return false
  }
}

/** True once this person's data is served from IndexedDB. */
export function usingLocalDb(): boolean { return !!activePrefix }

/** Forget the loaded person. Queued writes are not dropped: flushLocalDb still commits them. */
export function deactivateLocalDb() {
  activePrefix = ''
  cache.clear()
}

const inDb = (key: string) => {
  if (!activePrefix || !key.startsWith(activePrefix)) return false
  return (DATA_NAMES as readonly string[]).includes(key.slice(activePrefix.length))
}

/** Read a data key (a list, the sync log, parked copies). */
export function dget(key: string): string | null {
  if (inDb(key)) return cache.get(key) ?? null
  return localStorage.getItem(key)
}

/** Write a data key. Throws like localStorage.setItem when it is the backing store. */
export function dset(key: string, value: string): void {
  if (!inDb(key)) { localStorage.setItem(key, value); return }
  cache.set(key, value)
  pending.set(key, value)
  schedule()
}

export function dremove(key: string): void {
  if (!inDb(key)) { localStorage.removeItem(key); return }
  cache.delete(key)
  pending.set(key, null)
  schedule()
}

/** Delete every IndexedDB row for one person (sign-out wipe). Queued writes for them are dropped. */
export function dwipe(org: string, user: string): Promise<void> {
  const prefix = prefixOf(org, user)
  for (const k of [...pending.keys()]) if (k.startsWith(prefix)) pending.delete(k)
  if (activePrefix === prefix) cache.clear()
  if (!idbSupported()) return Promise.resolve()
  // Commit what other keys still wait for first, then the delete, in order.
  void flushLocalDb()
  notStarted++
  chain = chain.then(async () => {
    notStarted--
    try {
      const db = await openDb()
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(rangeOf(prefix))
      await done(tx)
    } catch (e) { console.warn('Could not clear saved data on this device', e) }
  })
  return chain
}

/** Hooks for storage failures, so the sync engine can tell the person. */
export function onLocalDbWrite(handlers: { fail: (e: unknown) => void, ok: () => void } | null) {
  onFail = handlers?.fail ?? null
  onOk = handlers?.ok ?? null
}

let microtaskQueued = false
/**
 * Writes made in the same synchronous turn share one transaction: the commit
 * is queued as a microtask, so there is no timer window in which a navigation
 * or pagehide could drop them.
 */
function schedule() {
  if (microtaskQueued) return
  microtaskQueued = true
  queueMicrotask(() => { microtaskQueued = false; void flushLocalDb() })
}

function startCommit(db: IDBDatabase, batch: Map<string, string | null>): Promise<void> {
  const tx = db.transaction(STORE, 'readwrite')
  const store = tx.objectStore(STORE)
  for (const [k, v] of batch) {
    if (v === null) store.delete(k)
    else store.put(v, k)
  }
  return done(tx)
}

async function commit(batch: Map<string, string | null>) {
  try {
    await startCommit(await openDb(), batch)
    if (failing) { failing = false; onOk?.() }
  } catch (e) {
    commitFailed(batch, e)
  }
}

function commitFailed(batch: Map<string, string | null>, e: unknown) {
  // Keep the data: put it back unless a newer write already replaced it.
  for (const [k, v] of batch) if (!pending.has(k)) pending.set(k, v)
  if (!failing) { failing = true; onFail?.(e) }
  if (!timer) timer = setTimeout(() => { timer = undefined; void flushLocalDb() }, RETRY_MS)
}

/**
 * Commit every queued write now, in one transaction. Resolves when it (and
 * anything queued before it) is on disk. Never rejects: a failed commit keeps
 * the data queued, tells the sync engine, and retries.
 */
export function flushLocalDb(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = undefined }
  if (pending.size) {
    const batch = new Map(pending)
    pending.clear()
    if (dbSync && notStarted === 0) {
      // Open the transaction in this turn, so a pagehide right after still commits.
      // Transactions run in creation order, so this stays behind earlier ones.
      let started: Promise<void>
      try { started = startCommit(dbSync, batch) } catch (e) { started = Promise.reject(e) }
      const prev = chain
      chain = prev.then(() => started).then(
        () => { if (failing) { failing = false; onOk?.() } },
        e => commitFailed(batch, e),
      )
    } else {
      notStarted++
      chain = chain.then(() => { notStarted--; return commit(batch) })
    }
  }
  return chain
}

/** Test seam: forget everything in memory and close the connection. */
export async function resetLocalDbForTests() {
  if (timer) clearTimeout(timer)
  timer = undefined
  pending.clear()
  cache.clear()
  activePrefix = ''
  failing = false
  onFail = null
  onOk = null
  chain = Promise.resolve()
  notStarted = 0
  microtaskQueued = false
  dbSync = null
  if (dbp) { try { (await dbp).close() } catch { /* never opened */ } }
  dbp = null
}
