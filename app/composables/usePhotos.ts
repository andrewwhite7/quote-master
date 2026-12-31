// Offline-first job photo queue.
//
// Full-resolution originals live in IndexedDB (photoStore) until they upload
// to the private job-photos bucket. Once uploaded, the small Photo metadata
// record goes through the normal store/sync path so every device sees it.

import { computed, shallowRef } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Job, Photo } from '~/utils/types'
import { uid } from '~/utils/helpers'
import { deletePhoto, listPhotos, markRowReady, putPhoto, shouldForgetPhoto, uploadedMissingFromState, uploadsToRequeue, withPhotoOwner } from '~/utils/photoStore'
import { PHOTO_NOT_SAVED, enqueuePhotoWork } from '~/utils/photoDefer'
import { photoContentType, typedPhotoFile, UNSUPPORTED_PHOTO } from '~/utils/photoType'
import { photoErrorMessage, photoFailureKind, shouldGiveUpPhoto } from '~/utils/photoUpload'
import { bindWrites, deferInput, photoTick, writable } from '~/utils/writeGate'
import type { PhotoRecord, PhotoUploadStatus } from '~/utils/photoStore'
import { useStore } from './useStore'
import { useSession } from './useSession'

export interface PhotoView {
  id: string
  jobId: string
  customerId?: string
  equipmentId?: string
  path?: string
  contentType: string
  size: number
  takenAt: string
  status: PhotoUploadStatus
  error?: string
  giveUp?: boolean
  caption?: string
  url?: string
}

const BUCKET = 'job-photos'
const MAX_BYTES = 25 * 1024 * 1024

// Shared by every component, and reloaded when the signed-in company changes.
const records = shallowRef<PhotoRecord[]>([])
const loadedOrg = shallowRef('')
let loaded = false
let loadOrg = ''
let loadPromise: Promise<void> | null = null
let loadGen = 0

let storeRef: ReturnType<typeof useStore> | null = null
let clientRef: SupabaseClient | null = null
let orgRef = ''

let pumping: Promise<void> | null = null
let pumpAgain = false
let autoInstalled = false
let timer: ReturnType<typeof setInterval> | undefined
/** Only the tab that holds the company lock may upload or touch photo rows. */
let active = false
/** Photos the user removed. A cache reload must not be treated as one of these. */
const deletedIds = new Set<string>()
/** When a failed photo may be tried again, and how long the wait after that one was. */
const retryAt = new Map<string, { at: number, wait: number }>()
const RETRY_FIRST_MS = 15_000
const RETRY_MAX_MS = 10 * 60_000

function noteFailure(id: string) {
  const wait = Math.min((retryAt.get(id)?.wait ?? RETRY_FIRST_MS / 2) * 2, RETRY_MAX_MS)
  retryAt.set(id, { at: Date.now() + wait, wait })
}

const errorMessage = (e: unknown) => photoErrorMessage(e)

function touch() {
  records.value = [...records.value]
}

/** Photos whose upload failed. The sync chip counts them so a tech does not leave thinking they are up. */
export function failedPhotoCount(): number {
  return records.value.filter((r) => r.status === 'failed' && (!loadedOrg.value || r.orgId === loadedOrg.value)).length
}

function stillRetrying(record: PhotoRecord) {
  return record.status === 'queued' || (record.status === 'failed' && !record.giveUp)
}

function hasPending() {
  return records.value.some(stillRetrying)
}

function updateTimer() {
  if (typeof window === 'undefined') return
  if (!active || !hasPending()) {
    stopTimer()
    return
  }
  if (timer === undefined) timer = setInterval(() => photoTick(), 15_000)
}

function stopTimer() {
  if (timer !== undefined) clearInterval(timer)
  timer = undefined
}

async function ensureLoaded(orgId: string): Promise<void> {
  if (!orgId) {
    stopTimer()
    records.value = []
    loadedOrg.value = ''
    loaded = false
    return
  }
  if (loaded && loadedOrg.value === orgId) return
  if (loadPromise && loadOrg === orgId) return loadPromise

  loadedOrg.value = orgId
  loaded = false
  records.value = []
  loadOrg = orgId
  const gen = loadGen
  const run = (async () => {
    let rows: PhotoRecord[] = []
    try {
      rows = await listPhotos(orgId)
    } catch {
      rows = []
    }
    // A newer company, or a lock handoff, may have started while IndexedDB was reading.
    if (gen !== loadGen || loadedOrg.value !== orgId) return
    records.value = rows.filter((r) => r.orgId === orgId)
    loaded = true
    updateTimer()
  })()
  loadPromise = run
  try {
    await run
  } finally {
    if (loadPromise === run) loadPromise = null
  }
}

/** Queue the action while the resume check is in flight. Reject once the hold is lost. */
function holdPhotoWork(go: () => Promise<void>): Promise<void> {
  if (deferInput()) return enqueuePhotoWork(go)
  throw new Error(PHOTO_NOT_SAVED)
}

async function adoptPendingRows() {
  if (!active || !writable() || !storeRef) return
  const dead = storeRef.sync.tombstoneIds('photos')
  for (const record of uploadedMissingFromState(records.value, storeRef.state.photos, dead)) {
    if (!active || !writable() || !storeRef || !record.path) return
    storeRef.addPhoto(metadataFor(record, record.path))
    record.rowPending = false
    try { await putPhoto({ ...record }) } catch { /* the row is in the store; the flag clears on the next save */ }
  }
}

function onOnline() {
  if (!active || !writable()) return
  void retryFailedOnline(true)
}

function installAutoPump() {
  if (!active || autoInstalled || typeof window === 'undefined') return
  autoInstalled = true
  window.addEventListener('online', onOnline)
  updateTimer()
}

/** This tab is the writer. Load the local queue, adopt orphaned uploads, and pump. */
export async function startPhotoSync(client: SupabaseClient, orgId: string) {
  if (!orgId) return
  // Finish the upload that was running when the lock moved, before replacing
  // the cache. Otherwise that upload looks at a new array, thinks the photo
  // was deleted, and removes the file.
  if (pumping) {
    try { await pumping } catch { /* the upload records its own failure */ }
  }
  active = true
  retryAt.clear()
  bindWrites({ photoPump: () => { if (active && writable()) void retryFailedOnline() } })
  loadGen++
  loaded = false
  loadPromise = null
  clientRef = client
  try { storeRef = useStore() } catch { return }
  orgRef = orgId
  installAutoPump()
  await ensureLoaded(orgId)
  if (!active || orgRef !== orgId || !storeRef) return
  const dead = storeRef.sync.tombstoneIds('photos')
  for (const record of uploadsToRequeue(records.value, dead)) {
    if (!active || !writable()) return
    record.status = 'queued'
    record.error = undefined
    try { await putPhoto({ ...record }) } catch { /* memory is already queued; the pump retries */ }
  }
  await adoptPendingRows()
  if (writable()) void pump()
}

/** Stop the queue. Call when this tab gives up the lock, before its store is dropped. */
export function stopPhotoSync() {
  active = false
  pumpAgain = false
  stopTimer()
  if (autoInstalled && typeof window !== 'undefined') {
    window.removeEventListener('online', onOnline)
    autoInstalled = false
  }
}

/**
 * Resolves when the upload running now (if any) has finished, or after a short
 * wait so a stalled network never blocks a sign-in. A user switch waits on this
 * before moving the queue to the new owner (#204).
 */
export async function photoPumpSettled(maxMs = 3000) {
  if (!pumping) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((r) => { timer = setTimeout(r, maxMs) })
  try { await Promise.race([pumping.catch(() => {}), timeout]) } finally { clearTimeout(timer) }
}

/**
 * Failed uploads get another chance when signal comes back, when a sync gets
 * through, and on the 15 s timer. Phones often never fire "online".
 */
export async function retryFailedPhotos() {
  if (!records.value.some((r) => r.status === 'failed' && !r.giveUp)) return
  await retryFailedOnline()
}

/**
 * Failed photos wait 15 s, then 30 s, 1 min, and so on up to 10 min between
 * tries. A permanent refusal (HTTP 400, bad type, too large) stops retrying
 * and stays on the device with Retry and Discard. Transient, offline, and
 * auth failures keep retrying. Coming back online (`force`) skips the wait.
 * Offline does nothing: a photo that cannot upload stays "failed" and counted.
 */
async function retryFailedOnline(force = false) {
  if (!active || !writable()) return
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const orgId = orgRef
  if (!orgId) return
  await ensureLoaded(orgId)
  for (const r of records.value) {
    if (!writable()) return
    if (r.orgId !== orgId || r.status !== 'failed' || r.giveUp) continue
    if (!force && Date.now() < (retryAt.get(r.id)?.at ?? 0)) continue
    r.status = 'queued'
    r.error = undefined
    try {
      await putPhoto({ ...r })
    } catch {
      // The in-memory state is already queued; the next save will retry.
    }
    // It may have been removed while IndexedDB was saving.
    if (!writable()) return
    if (!records.value.some((x) => x.id === r.id && x.orgId === orgId)) {
      try { await deletePhoto(orgId, r.id) } catch { /* already gone */ }
    }
  }
  touch()
  updateTimer()
  await pump()
}

function extensionFor(contentType: string, blob: Blob): string {
  const fromName = typeof File !== 'undefined' && blob instanceof File
    ? blob.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]
    : undefined
  if (fromName) return fromName.toLowerCase()
  const mime = contentType.toLowerCase().split(';')[0]!.trim()
  const known: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/heic': 'heic',
    'image/heif': 'heif',
    'image/gif': 'gif',
  }
  if (known[mime]) return known[mime]
  const subtype = mime.split('/')[1]
  return subtype && /^[a-z0-9]{1,8}$/.test(subtype) ? subtype : 'jpg'
}

function metadataFor(record: PhotoRecord, path: string): Photo {
  return {
    id: record.id,
    jobId: record.jobId,
    customerId: record.customerId,
    equipmentId: record.equipmentId,
    path,
    contentType: record.contentType,
    size: record.size,
    takenAt: record.takenAt,
    createdAt: record.createdAt,
  }
}

function mergePhotos(storePhotos: Photo[], orgId: string): PhotoView[] {
  const byId = new Map<string, PhotoView>()
  for (const p of storePhotos) {
    byId.set(p.id, {
      id: p.id,
      jobId: p.jobId,
      customerId: p.customerId,
      equipmentId: p.equipmentId,
      path: p.path,
      contentType: p.contentType,
      size: p.size,
      takenAt: p.takenAt,
      status: 'uploaded',
      caption: p.caption,
    })
  }
  // Local status wins: a queued/failed photo must stay visible even if an old
  // metadata row exists, and an uploaded local row keeps its offline blob.
  for (const r of records.value) {
    if (r.orgId !== orgId) continue
    const existing = byId.get(r.id)
    byId.set(r.id, {
      id: r.id,
      jobId: r.jobId,
      customerId: r.customerId,
      equipmentId: r.equipmentId,
      path: r.path ?? existing?.path,
      contentType: r.contentType,
      size: r.size,
      takenAt: r.takenAt,
      status: r.status,
      error: r.error,
      giveUp: r.giveUp,
      caption: existing?.caption,
    })
  }
  return [...byId.values()].sort((a, b) => (b.takenAt || '').localeCompare(a.takenAt || ''))
}

/**
 * Upload every queued original. Only one pump runs at a time; calls made while
 * it is busy schedule another pass so newly queued photos are not stranded.
 */
async function pump(): Promise<void> {
  if (!active || !writable()) return
  await adoptPendingRows()
  if (!active || !writable()) return
  if (pumping) {
    pumpAgain = true
    return pumping
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  const orgId = orgRef
  const store = storeRef
  const client = clientRef
  if (!orgId || !store || !client) return

  const run = (async () => {
    await ensureLoaded(orgId)
    do {
      pumpAgain = false
      const batch = records.value.filter((r) => r.orgId === orgId && r.status === 'queued')
      for (const record of batch) {
        if (!active || !writable()) break
        if (record.status !== 'queued' || !records.value.includes(record)) continue
        let path = `${orgId}/${record.jobId}/${record.id}.${extensionFor(record.contentType, record.blob)}`
        const forgotten = () => shouldForgetPhoto(record.id, [...deletedIds], storeRef?.sync.tombstoneIds('photos') ?? [])
        // Only an explicit delete removes the file. Losing the object from the
        // cache (the lock moved and IndexedDB was re-read) is not a delete.
        const forget = async (storedPath?: string) => {
          if (!writable()) return
          try {
            await deletePhoto(orgId, record.id, record.owner)
          } catch {
            // Already gone.
          }
          if (!storedPath) return
          try {
            await client.storage.from(BUCKET).remove([storedPath])
          } catch {
            // The local deletion still stands.
          }
        }
        try {
          if (!writable()) break
          record.status = 'uploading'
          record.error = undefined
          await putPhoto({ ...record })
          if (!active || !writable()) { record.status = 'queued'; break }
          if (forgotten()) {
            await forget(record.path)
          } else {
            touch()
            // Old queue rows can still carry a blank or octet-stream type from
            // before Safari MIME sniffing. The bucket answers those with 400.
            try {
              const sniffed = await photoContentType(record.blob)
              if (record.contentType !== sniffed) record.contentType = sniffed
            } catch {
              throw Object.assign(new Error(UNSUPPORTED_PHOTO), { status: 415 })
            }
            path = `${orgId}/${record.jobId}/${record.id}.${extensionFor(record.contentType, record.blob)}`
            try { await putPhoto({ ...record }) } catch { /* upload can still use the sniffed type from memory */ }
            const { error } = await client.storage.from(BUCKET).upload(path, record.blob, {
              contentType: record.contentType,
              upsert: true,
            })
            if (error) throw error
            retryAt.delete(record.id)

            // Mark the row write before status flips to uploaded. A hide in
            // this gap used to leave an uploaded file with no photos row and
            // nothing for the next holder to adopt.
            markRowReady(record, path)
            record.attempts = 0
            record.giveUp = false
            try { await putPhoto({ ...record }) } catch { /* memory still has rowPending */ }
            if (!active || !writable()) break
            if (forgotten()) {
              record.rowPending = false
              await forget(path)
            } else if (active && writable() && storeRef && !storeRef.sync.tombstoneIds('photos').includes(record.id)) {
              storeRef.addPhoto(metadataFor(record, path))
              record.rowPending = false
              if (writable()) await putPhoto({ ...record })
            } else if (writable()) {
              record.rowPending = true
              await putPhoto({ ...record })
            }
          }
        } catch (e) {
          if (forgotten()) {
            await forget(record.path ?? path)
          } else {
            record.status = 'failed'
            record.error = errorMessage(e)
            record.attempts = (record.attempts ?? 0) + 1
            const kind = photoFailureKind(e)
            record.giveUp = shouldGiveUpPhoto(kind, record.attempts)
            if (!record.giveUp) noteFailure(record.id)
            else retryAt.delete(record.id)
            try {
              if (writable()) await putPhoto({ ...record })
            } catch {
              // Memory still has the failed state; retry can persist it later.
            }
          }
        }
        touch()
        updateTimer()
      }
    } while (pumpAgain)
  })()

  pumping = run
  try {
    await run
  } finally {
    pumping = null
    const rerun = pumpAgain
    pumpAgain = false
    updateTimer()
    if (rerun && active && writable()) void pump()
  }
}

export function usePhotos() {
  const store = useStore()
  const { session } = useSession()
  const supabase = useSupabaseClient()

  storeRef = store
  clientRef = supabase
  const orgId = session.member?.orgId ?? ''
  if (orgId) {
    orgRef = orgId
    void ensureLoaded(orgId)
  } else if (!session.member) {
    orgRef = ''
  }
  if (active) installAutoPump()

  function photosForJob(jobId: string) {
    return computed(() => {
      const id = session.member?.orgId ?? orgRef
      return mergePhotos(store.state.photos, id).filter((p) => p.jobId === jobId)
    })
  }

  function photosForCustomer(customerId: string) {
    return computed(() => {
      const id = session.member?.orgId ?? orgRef
      return mergePhotos(store.state.photos, id).filter((p) => p.customerId === customerId)
    })
  }

  function photosForEquipment(equipmentId: string) {
    return computed(() => {
      const id = session.member?.orgId ?? orgRef
      return mergePhotos(store.state.photos, id).filter((p) => p.equipmentId === equipmentId)
    })
  }

  /** Save every original first (so one oversized file cannot split a batch). */
  async function addFiles(files: FileList | File[], job: Job): Promise<void> {
    const orgId = session.member?.orgId ?? orgRef
    if (!orgId) throw new Error('Sign in before adding photos.')
    const list = Array.from(files)
    const tooBig = list.find((f) => f.size > MAX_BYTES)
    if (tooBig) throw new Error(`"${tooBig.name}" is larger than 25 MB.`)
    if (!list.length) return
    if (!writable()) return holdPhotoWork(() => commitFiles(orgId, list, job))
    await commitFiles(orgId, list, job)
  }

  async function commitFiles(orgId: string, list: File[], job: Job): Promise<void> {
    if (!writable()) return holdPhotoWork(() => commitFiles(orgId, list, job))
    await ensureLoaded(orgId)
    if (!writable()) return holdPhotoWork(() => commitFiles(orgId, list, job))
    orgRef = orgId
    const now = new Date().toISOString()
    for (let i = 0; i < list.length; i++) {
      const picked = list[i]!
      if (!writable()) return holdPhotoWork(() => commitFiles(orgId, list.slice(i), job))
      // iPhone Safari often leaves type empty; storage then refuses the upload.
      const file = await typedPhotoFile(picked)
      if (!writable()) return holdPhotoWork(() => commitFiles(orgId, list.slice(i), job))
      const id = uid()
      const record: PhotoRecord = withPhotoOwner<PhotoRecord>({
        key: `${orgId}/${id}`,
        orgId,
        id,
        jobId: job.id,
        customerId: job.customerId,
        equipmentId: job.equipmentId,
        contentType: file.type || 'image/jpeg',
        size: file.size,
        takenAt: file.lastModified ? new Date(file.lastModified).toISOString() : now,
        createdAt: now,
        status: 'queued',
        blob: file,
      })
      // Store the original File/Blob untouched, then show it immediately.
      // A failed IndexedDB write must not drop the photo: putPhoto keeps it
      // in memory, and the pump can still upload from there.
      try { await putPhoto(record) } catch { /* memory still has the queued photo */ }
      records.value = [record, ...records.value]
    }
    updateTimer()
    await pump()
  }

  async function retry(id: string): Promise<void> {
    if (!writable()) return holdPhotoWork(() => retry(id))
    const orgId = session.member?.orgId ?? orgRef
    await ensureLoaded(orgId)
    const record = records.value.find((r) => r.id === id && r.orgId === orgId)
    if (!record) return
    if (!writable()) return
    record.status = 'queued'
    record.error = undefined
    record.giveUp = false
    record.attempts = 0
    retryAt.delete(id)
    await putPhoto({ ...record })
    // A delete may have happened while the status was being saved.
    if (shouldForgetPhoto(id, [...deletedIds], storeRef?.sync.tombstoneIds('photos') ?? [])) {
      try { if (writable()) await deletePhoto(orgId, id) } catch { /* already gone */ }
      return
    }
    touch()
    updateTimer()
    await pump()
  }

  /** Local deletion always sticks; storage/metadata removal is best-effort. */
  async function remove(
    photo: Pick<PhotoView, 'id' | 'path'> & { status?: PhotoUploadStatus },
  ): Promise<void> {
    if (!writable()) return holdPhotoWork(() => remove(photo))
    const orgId = session.member?.orgId ?? orgRef
    const local = records.value.find((r) => r.id === photo.id && r.orgId === orgId)
    const stored = store.state.photos.find((p) => p.id === photo.id)
    const wasUploaded = local?.status === 'uploaded' || photo.status === 'uploaded' || !!stored
    const path = local?.path ?? photo.path ?? stored?.path

    deletedIds.add(photo.id)
    records.value = records.value.filter((r) => !(r.id === photo.id && r.orgId === orgId))
    updateTimer()
    try {
      if (orgId && writable()) await deletePhoto(orgId, photo.id)
    } catch {
      // The record is already gone from the visible queue.
    }

    if (!wasUploaded) return
    if (path && writable()) {
      try {
        await clientRef?.storage.from(BUCKET).remove([path])
      } catch {
        // Offline: the metadata is still deleted locally, which is what matters.
      }
    }
    try {
      if (writable()) store.deletePhoto(photo.id)
    } catch {
      // Ignore a store that has already closed during sign-out.
    }
  }

  /**
   * Object URLs belong to the caller, which must revoke them. Remote photos
   * get a one-hour signed URL from the private bucket.
   */
  async function urlFor(photo: Pick<PhotoView, 'id' | 'path'>): Promise<string> {
    const orgId = session.member?.orgId ?? orgRef
    await ensureLoaded(orgId)
    const local = records.value.find((r) => r.id === photo.id && r.orgId === orgId)
    if (local?.blob) {
      try {
        return URL.createObjectURL(local.blob)
      } catch {
        return ''
      }
    }
    const path = local?.path ?? photo.path
    if (!path || !clientRef) return ''
    try {
      const { data, error } = await clientRef.storage.from(BUCKET).createSignedUrl(path, 60 * 60)
      if (error) return ''
      return data?.signedUrl ?? ''
    } catch {
      return ''
    }
  }

  return {
    photosForJob,
    photosForCustomer,
    photosForEquipment,
    addFiles,
    retry,
    remove,
    urlFor,
    pump,
  }
}