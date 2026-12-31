import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Job } from '../../app/utils/types'

const addPhoto = vi.fn()
const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])
const jpegFile = () => new File([jpegBytes], 'p.jpg', { type: 'image/jpeg' })

vi.mock('../../app/composables/useStore', () => ({
  useStore: () => ({ state: { photos: [] }, sync: { tombstoneIds: () => [] as string[] }, addPhoto }),
}))
vi.mock('../../app/composables/useSession', () => ({
  useSession: () => ({ session: { member: { orgId: 'org' } } }),
}))

import { listPhotos, resetPhotoStoreForTests, setPhotoOwner, wipePhotoStore } from '../../app/utils/photoStore'
import { failedPhotoCount, retryFailedPhotos, startPhotoSync, stopPhotoSync, usePhotos } from '../../app/composables/usePhotos'
import { resetWriteGate, setWriteHolding } from '../../app/utils/writeGate'

const storageClient = (upload: ReturnType<typeof vi.fn>, remove = vi.fn(async () => ({ error: null }))) =>
  ({ storage: { from: () => ({ upload, remove }) } }) as unknown as SupabaseClient

async function blobBytes(blob: Blob) {
  return new Uint8Array(await blob.arrayBuffer())
}

/** Drop the in-memory cache so the next read has to come from IndexedDB. */
function forgetMemory() {
  resetPhotoStoreForTests()
  setPhotoOwner('A')
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  await wipePhotoStore()
  resetPhotoStoreForTests()
  setPhotoOwner('A')
  indexedDB = new IDBFactory()
  setWriteHolding(true)
})

afterEach(async () => {
  vi.useRealTimers()
  stopPhotoSync()
  resetWriteGate()
  await wipePhotoStore()
  resetPhotoStoreForTests()
  vi.unstubAllGlobals()
  addPhoto.mockClear()
})

describe('parked photos persist in IndexedDB', () => {
  it('keeps a permanent 400 on disk across a queue restart, then Retry uploads and Discard removes it', async () => {
    let refuse = true
    const upload = vi.fn(async () => (refuse ? { error: { status: 400, message: 'Bad Request' } } : { error: null }))
    const remove = vi.fn(async () => ({ error: null }))
    const client = storageClient(upload, remove)
    vi.stubGlobal('useSupabaseClient', () => client)

    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(upload).toHaveBeenCalledTimes(1)
    const parkedId = (await listPhotos('org'))[0]!.id

    stopPhotoSync()
    forgetMemory()
    const stored = (await listPhotos('org')).find((r) => r.id === parkedId)
    expect(stored?.giveUp).toBe(true)
    expect(stored?.status).toBe('failed')
    expect(await blobBytes(stored!.blob)).toEqual(jpegBytes)

    await startPhotoSync(client, 'org')
    expect(upload).toHaveBeenCalledTimes(1)
    expect(failedPhotoCount()).toBe(1)

    vi.setSystemTime(Date.now() + 60_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(1)

    forgetMemory()
    const afterRetryWait = (await listPhotos('org')).find((r) => r.id === parkedId)
    expect(afterRetryWait?.giveUp).toBe(true)
    expect(await blobBytes(afterRetryWait!.blob)).toEqual(jpegBytes)

    refuse = false
    await usePhotos().retry(parkedId)
    expect(upload).toHaveBeenCalledTimes(2)
    expect(addPhoto).toHaveBeenCalledTimes(1)
    expect(failedPhotoCount()).toBe(0)

    forgetMemory()
    const retried = (await listPhotos('org')).find((r) => r.id === parkedId)
    expect(retried?.giveUp).toBeFalsy()
    expect(retried?.status).toBe('uploaded')

    await usePhotos().remove({ id: parkedId, status: 'uploaded', path: retried?.path })
    forgetMemory()
    expect(await listPhotos('org')).toEqual([])
    expect(failedPhotoCount()).toBe(0)
  })

  it.each([
    ['only body statusCode 403', { status: 400, statusCode: '403', message: 'Bad Request' }],
    ['only body statusCode 401', { status: 400, statusCode: '401', message: 'Bad Request' }],
    ['only a JWT message', { status: 400, message: 'jwt expired' }],
  ] as const)('keeps a 400 queued as auth when the error has %s', async (_label, error) => {
    const upload = vi.fn(async () => ({ error }))
    const client = storageClient(upload)
    vi.stubGlobal('useSupabaseClient', () => client)

    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(upload).toHaveBeenCalledTimes(1)

    forgetMemory()
    const queued = (await listPhotos('org'))[0]
    expect(queued?.status).toBe('failed')
    expect(queued?.giveUp).toBeFalsy()
    expect(await blobBytes(queued!.blob)).toEqual(jpegBytes)

    await startPhotoSync(client, 'org')
    vi.setSystemTime(Date.now() + 16_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(2)

    forgetMemory()
    const stillQueued = (await listPhotos('org'))[0]
    expect(stillQueued?.giveUp).toBeFalsy()
    expect(stillQueued?.status).toBe('failed')
    expect(failedPhotoCount()).toBe(1)
  })
})
