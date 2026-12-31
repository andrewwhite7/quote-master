// Original job photos waiting to upload (or kept for offline viewing).
//
// Metadata lives in the normal store/sync path; the full-resolution File/Blob
// lives here so a photo taken without signal survives reloads and is never
// recompressed. Records are scoped by org and by person, keyed
// `${orgId}/${owner}/${id}` (#204).

export type PhotoUploadStatus = 'queued' | 'uploading' | 'uploaded' | 'failed'

export interface PhotoRecord {
  key: string
  orgId: string
  /** The person who took the photo. Another person on this device never sees or uploads it. */
  owner?: string
  id: string
  jobId: string
  customerId?: string
  equipmentId?: string
  path?: string
  contentType: string
  size: number
  takenAt: string
  createdAt: string
  status: PhotoUploadStatus
  error?: string
  /** How many times this original has been sent. Survives a reload. */
  attempts?: number
  /**
   * Auto-retry has stopped. The original stays on the device until the
   * person taps Retry or Discard. Never deleted by the queue.
   */
  giveUp?: boolean
  /**
   * The file is in storage but the photos row was not saved yet (the tab lost
   * the lock between the two). Cleared once the row is in the store. Uploaded
   * records without this flag are kept for offline viewing and must not be
   * re-added: a missing row can mean another device deleted the photo.
   */
  rowPending?: boolean
  /** The original file, exactly as picked. Never resized or recompressed. */
  blob: Blob
}

/**
 * Uploads that finished in storage but never got a photos row. Skip anything
 * already in the store or deleted here (a tombstone). An uploaded record with
 * no rowPending flag is not adopted: the row may have been deleted on purpose.
 */
/**
 * The file is in storage. Mark the row write BEFORE status becomes `uploaded`,
 * so a hide in between cannot leave an uploaded record that nobody will adopt.
 */
export function markRowReady<T extends { status: string, path?: string, rowPending?: boolean, error?: string }>(record: T, path: string): T {
  record.path = path
  record.error = undefined
  record.rowPending = true
  record.status = 'uploaded'
  return record
}

export function uploadedMissingFromState<T extends { id: string, status: string, path?: string, rowPending?: boolean }>(
  rows: readonly T[],
  photos: readonly { id: string }[],
  tombstones: readonly string[] = [],
): T[] {
  const have = new Set(photos.map((p) => p.id))
  const dead = new Set(tombstones)
  return rows.filter((r) => r.status === 'uploaded' && r.rowPending && !!r.path && !have.has(r.id) && !dead.has(r.id))
}

/** An upload was in flight when this tab lost the lock. Skip ids deleted here. */
export function uploadsToRequeue<T extends { id: string, status: string }>(rows: readonly T[], tombstones: readonly string[] = []): T[] {
  const dead = new Set(tombstones)
  return rows.filter((r) => r.status === 'uploading' && !dead.has(r.id))
}

/**
 * Drop a file only when this device deleted that photo. A record missing from
 * the in-memory cache is not a delete: the cache is re-read when the lock moves.
 */
export function shouldForgetPhoto(id: string, deletedIds: readonly string[], tombstones: readonly string[] = []) {
  return deletedIds.includes(id) || tombstones.includes(id)
}

let owner = ''
let adopting: Promise<void> | null = null
const keyOf = (orgId: string, id: string, who: string = owner) => who ? `${orgId}/${who}/${id}` : `${orgId}/${id}`

/** Test helper: forget the in-memory queue and the current owner. */
export function resetPhotoStoreForTests() {
  memory.clear()
  owner = ''
  adopting = null
}

/** Whose queue this tab works on. Set at sign-in, before the queue is read. */
export function setPhotoOwner(userId: string) { owner = userId }

/**
 * Stamp a brand-new record with whoever is signed in now, so a later write of
 * the same record (the pump, after an upload) can never land in another
 * person's queue if they sign in mid-upload (#204).
 */
export function withPhotoOwner<T extends { owner?: string }>(record: T): T {
  return owner ? { ...record, owner } : record
}

const DB_NAME = 'qm-photos'
const STORE_NAME = 'photos'

let dbPromise: Promise<IDBDatabase> | null = null
let activeDb: IDBDatabase | null = null
let memoryOnly = false
const memory = new Map<string, PhotoRecord>()

function discardDb(db: IDBDatabase) {
  if (activeDb === db) {
    activeDb = null
    dbPromise = null
  }
  try { db.close() } catch { /* already closed */ }
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' })
        }
      }
      req.onsuccess = () => {
        const db = req.result
        activeDb = db
        db.onversionchange = () => discardDb(db)
        db.onclose = () => {
          if (activeDb === db) {
            activeDb = null
            dbPromise = null
          }
        }
        resolve(db)
      }
      req.onerror = () => reject(idbError(req.error, 'Photo storage did not open'))
      req.onblocked = () => reject(new Error('Photo storage is blocked by another tab'))
    })
  }
  return dbPromise
}

async function database(): Promise<IDBDatabase | null> {
  if (memoryOnly || typeof indexedDB === 'undefined') {
    memoryOnly = true
    return null
  }
  try {
    return await openDb()
  } catch {
    // Private browsing / locked-down webviews can expose indexedDB but refuse
    // to open it. Keep the queue usable for this page's lifetime.
    memoryOnly = true
    return null
  }
}

function copy(record: PhotoRecord): PhotoRecord {
  // Spread makes a plain object (safe for IndexedDB even if a caller passed a
  // reactive record); the Blob itself is kept by reference, never re-encoded.
  return { ...record, blob: record.blob }
}

/** On-disk shape. Playwright WebKit (and some Safari builds) reject Blob/File
 *  in IndexedDB with a null transaction error, while ArrayBuffer writes succeed. */
type StoredPhoto = Omit<PhotoRecord, 'blob'> & { blob?: Blob, bytes?: ArrayBuffer | Uint8Array }

async function toStored(record: PhotoRecord): Promise<StoredPhoto> {
  const { blob, ...rest } = copy(record)
  return { ...rest, bytes: await blob.arrayBuffer() }
}

function fromStored(row: StoredPhoto): PhotoRecord {
  if (row.blob instanceof Blob) return copy(row as PhotoRecord)
  const raw = row.bytes
  const bytes = new Uint8Array(raw ?? new ArrayBuffer(0))
  const { bytes: _bytes, blob: _blob, ...rest } = row
  return { ...rest, blob: new Blob([bytes], { type: row.contentType || 'application/octet-stream' }) }
}

/** WebKit can abort an IndexedDB transaction with a null error. Always throw an Error. */
function idbError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback)
}

const connectionClosing = (error: unknown) => {
  const e = error as { name?: string, message?: string } | null
  return e?.name === 'InvalidStateError' || /connection is closing|database.*clos/i.test(e?.message ?? '')
}

/** Retry once with a fresh connection if WebKit closes IndexedDB mid-action. */
async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>, fallback: () => T | Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = await database()
    if (!db) return fallback()
    try {
      return await run(db)
    } catch (error) {
      if (attempt === 0 && connectionClosing(error)) {
        discardDb(db)
        continue
      }
      throw error
    }
  }
  throw new Error('Photo storage did not reopen')
}

export async function putPhoto(record: PhotoRecord): Promise<void> {
  // The record's own owner wins: an upload still running when another person
  // signs in must stay in the first person's queue.
  const who = record.owner ?? owner
  const value = copy({ ...record, owner: who || undefined, key: keyOf(record.orgId, record.id, who) })
  const stored = await toStored(value)
  try {
    const persisted = await withDatabase(async (db) => {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        tx.objectStore(STORE_NAME).put(stored)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(idbError(tx.error, 'Photo storage write failed'))
        tx.onabort = () => reject(idbError(tx.error, 'Photo storage write aborted'))
      })
      return true
    }, () => {
      memory.set(value.key, value)
      return false
    })
    // A later successful write must drop a stale failed-write copy, or
    // listPhotos would keep merging it after IndexedDB already has the row.
    if (persisted) memory.delete(value.key)
  } catch (error) {
    // Keep the shot the tech just took. The queue can still upload from memory
    // even when WebKit refuses the IndexedDB write.
    memory.set(value.key, value)
    throw idbError(error, 'Photo storage write failed')
  }
}

export async function listPhotos(orgId: string): Promise<PhotoRecord[]> {
  if (adopting) { try { await adopting } catch { /* adoption is best effort */ } }
  const mine = (r: { orgId: string, owner?: string }) => r.orgId === orgId && (r.owner ?? '') === owner
  const rows = await withDatabase((db) => new Promise<PhotoRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).getAll()
    req.onsuccess = () => {
      const found = (req.result as StoredPhoto[]).filter(mine)
      resolve(found.map(fromStored))
    }
    req.onerror = () => reject(idbError(req.error, 'Photo storage read failed'))
    tx.onabort = () => reject(idbError(tx.error, 'Photo storage read aborted'))
  }), () => [...memory.values()].filter(mine).map(copy))
  const have = new Set(rows.map((r) => r.id))
  const pending = [...memory.values()].filter((r) => mine(r) && !have.has(r.id)).map(copy)
  return pending.length ? [...pending, ...rows] : rows
}

export async function deletePhoto(orgId: string, id: string, who?: string): Promise<void> {
  const key = keyOf(orgId, id, who ?? owner)
  await withDatabase((db) => new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(idbError(tx.error, 'Photo storage delete failed'))
    tx.onabort = () => reject(idbError(tx.error, 'Photo storage delete aborted'))
  }), () => undefined)
  // IndexedDB delete of a missing key succeeds, so the memory fallback never
  // ran. Always drop the failed-write copy or listPhotos would revive it.
  memory.delete(key)
}

/**
 * Photos queued before the queue was per person have no owner. They move to
 * the person on record as owning this device's data, and nobody else.
 */
export function adoptCompanyPhotos(orgId: string, userId: string): Promise<void> {
  const run = (async () => {
    const legacy = await withDatabase((db) => new Promise<PhotoRecord[]>((resolve, reject) => {
      const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll()
      req.onsuccess = () => resolve((req.result as StoredPhoto[]).filter((r) => r.orgId === orgId && !r.owner).map(fromStored))
      req.onerror = () => reject(idbError(req.error, 'Photo storage read failed'))
    }), () => [...memory.values()].filter((r) => r.orgId === orgId && !r.owner))
    for (const r of legacy) {
      const oldKey = r.key
      const next = copy({ ...r, owner: userId, key: `${orgId}/${userId}/${r.id}` })
      const stored = await toStored(next)
      const persisted = await withDatabase(async (db) => {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite')
          const store = tx.objectStore(STORE_NAME)
          store.put(stored)
          store.delete(oldKey)
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(idbError(tx.error, 'Photo storage write failed'))
          tx.onabort = () => reject(idbError(tx.error, 'Photo storage write aborted'))
        })
        return true
      }, () => {
        memory.delete(oldKey)
        memory.set(next.key, next)
        return false
      })
      if (persisted) {
        memory.delete(oldKey)
        memory.delete(next.key)
      }
    }
  })()
  adopting = run
  return run.finally(() => { if (adopting === run) adopting = null })
}

/** Drop every photo on this device, including another person's queue. Account deletion only. */
export function wipePhotoStore(): Promise<void> {
  memory.clear()
  adopting = null
  owner = ''
  memoryOnly = false
  const db = activeDb
  activeDb = null
  dbPromise = null
  try { db?.close() } catch { /* already closed */ }
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB_NAME)
    req.onsuccess = () => resolve()
    req.onerror = () => resolve()
    req.onblocked = () => resolve()
  })
}
