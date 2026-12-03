// Original job photos waiting to upload (or kept for offline viewing).
//
// Metadata lives in the normal store/sync path; the full-resolution File/Blob
// lives here so a photo taken without signal survives reloads and is never
// recompressed. Records are scoped by org and keyed `${orgId}/${id}`.

export type PhotoUploadStatus = 'queued' | 'uploading' | 'uploaded' | 'failed'

export interface PhotoRecord {
  key: string
  orgId: string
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
  /** The original file, exactly as picked. Never resized or recompressed. */
  blob: Blob
}

const DB_NAME = 'qm-photos'
const STORE_NAME = 'photos'

let dbPromise: Promise<IDBDatabase> | null = null
let memoryOnly = false
const memory = new Map<string, PhotoRecord>()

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
        db.onversionchange = () => {
          db.close()
          dbPromise = null
        }
        resolve(db)
      }
      req.onerror = () => reject(req.error)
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

export async function putPhoto(record: PhotoRecord): Promise<void> {
  const value = copy({ ...record, key: `${record.orgId}/${record.id}` })
  const db = await database()
  if (!db) {
    memory.set(value.key, value)
    return
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(value)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function listPhotos(orgId: string): Promise<PhotoRecord[]> {
  const db = await database()
  if (!db) {
    return [...memory.values()].filter((r) => r.orgId === orgId).map(copy)
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).getAll()
    req.onsuccess = () => {
      const rows = (req.result as PhotoRecord[]).filter((r) => r.orgId === orgId)
      resolve(rows.map(copy))
    }
    req.onerror = () => reject(req.error)
  })
}

export async function deletePhoto(orgId: string, id: string): Promise<void> {
  const key = `${orgId}/${id}`
  const db = await database()
  if (!db) {
    memory.delete(key)
    return
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}