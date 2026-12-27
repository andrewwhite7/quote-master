import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deletePhoto, listPhotos, putPhoto, resetPhotoStoreForTests, setPhotoOwner, wipePhotoStore, type PhotoRecord } from '../../app/utils/photoStore'

const photo = (id: string): PhotoRecord => ({
  key: `org1/${id}`,
  orgId: 'org1',
  id,
  jobId: 'j1',
  contentType: 'image/png',
  size: 4,
  takenAt: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  status: 'queued',
  blob: new Blob(['png'], { type: 'image/png' }),
})

beforeEach(async () => {
  await wipePhotoStore()
  resetPhotoStoreForTests()
  setPhotoOwner('userA')
  indexedDB = new IDBFactory()
})
afterEach(async () => {
  await wipePhotoStore()
  resetPhotoStoreForTests()
})

describe('photo IndexedDB writes (#70)', () => {
  it('stores a photo and reads it back', async () => {
    await putPhoto(photo('p1'))
    const rows = await listPhotos('org1')
    expect(rows.map((r) => r.id)).toEqual(['p1'])
    expect(rows[0]!.blob).toBeInstanceOf(Blob)
    expect(await rows[0]!.blob.text()).toBe('png')
  })

  it('reads a legacy IndexedDB row that still stores a Blob', async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('qm-photos', 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('photos')) req.result.createObjectStore('photos', { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('photos', 'readwrite')
      tx.objectStore('photos').put({ ...photo('legacy'), owner: 'userA', key: 'org1/userA/legacy' })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    const rows = await listPhotos('org1')
    expect(rows.map((r) => r.id)).toContain('legacy')
    expect(await rows.find((r) => r.id === 'legacy')!.blob.text()).toBe('png')
  })

  it('rejects with an Error when the IndexedDB write aborts with a null error', async () => {
    await putPhoto(photo('seed'))
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function () {
      const tx = {
        error: null,
        objectStore: () => ({ put: () => undefined }),
        oncomplete: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onabort: null as ((ev: Event) => void) | null,
      }
      queueMicrotask(() => { tx.onabort?.(new Event('abort')) })
      return tx as unknown as IDBTransaction
    }
    try {
      await expect(putPhoto(photo('p2'))).rejects.toBeInstanceOf(Error)
      await expect(putPhoto(photo('p2'))).rejects.toThrow(/Photo storage write aborted/)
    } finally {
      IDBDatabase.prototype.transaction = original
    }
    const rows = await listPhotos('org1')
    expect(rows.map((r) => r.id).sort()).toEqual(['p2', 'seed'])
  })

  it('deletes a photo that only landed in memory after an IndexedDB write abort', async () => {
    await putPhoto(photo('seed'))
    const original = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function () {
      const tx = {
        error: null,
        objectStore: () => ({ put: () => undefined }),
        oncomplete: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onabort: null as ((ev: Event) => void) | null,
      }
      queueMicrotask(() => { tx.onabort?.(new Event('abort')) })
      return tx as unknown as IDBTransaction
    }
    try {
      await expect(putPhoto(photo('p2'))).rejects.toThrow(/Photo storage write aborted/)
    } finally {
      IDBDatabase.prototype.transaction = original
    }
    expect((await listPhotos('org1')).map((r) => r.id).sort()).toEqual(['p2', 'seed'])
    await deletePhoto('org1', 'p2')
    expect((await listPhotos('org1')).map((r) => r.id)).toEqual(['seed'])
  })
})
