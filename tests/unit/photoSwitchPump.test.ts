import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Job } from '../../app/utils/types'

// #204: the real addFiles -> commitFiles -> pump path, with a user switch while
// the upload is still running. No owner is set by hand: commitFiles must stamp
// it, or the pump's write after the upload lands in the new person's queue.

const addPhoto = vi.fn()
/** Minimal JPEG header. The queue rejects bytes that are not a real image. */
const jpegFile = () => new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])], 'p.jpg', { type: 'image/jpeg' })
vi.mock('../../app/composables/useStore', () => ({
  useStore: () => ({ state: { photos: [] }, sync: { tombstoneIds: () => [] as string[] }, addPhoto }),
}))
vi.mock('../../app/composables/useSession', () => ({
  useSession: () => ({ session: { member: { orgId: 'org' } } }),
}))

import { listPhotos, resetPhotoStoreForTests, setPhotoOwner } from '../../app/utils/photoStore'
import { failedPhotoCount, photoPumpSettled, retryFailedPhotos, startPhotoSync, stopPhotoSync, usePhotos } from '../../app/composables/usePhotos'
import { photoTick, resetWriteGate, setWriteHolding } from '../../app/utils/writeGate'

// Only the clock is faked, so the retry wait can be stepped over without real waiting.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }) })

afterEach(() => {
  vi.useRealTimers()
  stopPhotoSync()
  resetWriteGate()
  resetPhotoStoreForTests()
  vi.unstubAllGlobals()
  addPhoto.mockClear()
})

describe('photo queue across a user switch, through the real pump (#204)', () => {
  it('keeps a new photo in A\'s queue when B signs in before its upload finishes', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const upload = vi.fn(async () => { await gate; return { error: null } })
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)

    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')

    const file = jpegFile()
    const adding = usePhotos().addFiles([file], { id: 'job-1' } as Job)
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))

    // A signs out and B signs in while the upload is still running. The wait is
    // shorter than the upload, like a slow connection past the 3 s cap.
    stopPhotoSync()
    await photoPumpSettled(5)
    setPhotoOwner('B')

    release()
    await adding
    await vi.waitFor(async () => {
      setPhotoOwner('A')
      expect((await listPhotos('org')).length).toBe(1)
    })

    setPhotoOwner('B')
    expect(await listPhotos('org')).toEqual([])
    expect(addPhoto).not.toHaveBeenCalled()

    setPhotoOwner('A')
    const mine = await listPhotos('org')
    expect(mine).toHaveLength(1)
    expect(mine[0]!.owner).toBe('A')
  })
})

describe('a failed upload retries on its own (#210)', () => {
  it('is counted while failed, then uploads after a retry once the network is back', async () => {
    let up = false
    const upload = vi.fn(async () => (up ? { error: null } : { error: new Error('network') }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')

    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(failedPhotoCount()).toBe(1)

    up = true
    vi.setSystemTime(Date.now() + 16_000) // past the first retry wait
    await retryFailedPhotos()
    expect(failedPhotoCount()).toBe(0)
    expect(addPhoto).toHaveBeenCalledTimes(1)
  })

  it('waits longer after each failure instead of re-sending every tick', async () => {
    const upload = vi.fn(async () => ({ error: new Error('too big') }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(upload).toHaveBeenCalledTimes(1)

    // Inside the first 15 s: no new upload, still counted.
    vi.setSystemTime(Date.now() + 10_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(1)
    expect(failedPhotoCount()).toBe(1)

    // Past 15 s: one retry, which fails and doubles the wait to 30 s.
    vi.setSystemTime(Date.now() + 6_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 20_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Date.now() + 11_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(3)
    expect(failedPhotoCount()).toBe(1)
  })

  it('does not flip a failed photo back to queued while offline', async () => {
    const upload = vi.fn(async () => ({ error: new Error('network') }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(failedPhotoCount()).toBe(1)

    vi.stubGlobal('navigator', { onLine: false })
    vi.setSystemTime(Date.now() + 60_000)
    photoTick()
    await retryFailedPhotos()
    expect(failedPhotoCount()).toBe(1)
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it('the 15 s timer tick retries a failed photo without "online" firing', async () => {
    let up = false
    const upload = vi.fn(async () => (up ? { error: null } : { error: new Error('network') }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect(failedPhotoCount()).toBe(1)

    up = true
    vi.setSystemTime(Date.now() + 16_000)
    photoTick()
    await vi.waitFor(() => expect(failedPhotoCount()).toBe(0))
  })

  it('stops retrying a permanent 400, keeps the photo, and still uploads the next one', async () => {
    const upload = vi.fn(async (path: string) => {
      if (String(path).includes('job-bad')) return { error: { statusCode: '400', message: 'mime type application/octet-stream is not supported' } }
      return { error: null }
    })
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')

    await usePhotos().addFiles([jpegFile()], { id: 'job-bad' } as Job)
    expect(failedPhotoCount()).toBe(1)
    expect(upload).toHaveBeenCalledTimes(1)
    const parked = (await listPhotos('org')).find((r) => r.jobId === 'job-bad')
    expect(parked?.status).toBe('failed')
    expect(parked?.giveUp).toBe(true)
    expect(parked?.blob).toBeInstanceOf(Blob)

    vi.setSystemTime(Date.now() + 60_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(1)

    await usePhotos().addFiles([jpegFile()], { id: 'job-ok' } as Job)
    expect(upload).toHaveBeenCalledTimes(2)
    expect(addPhoto).toHaveBeenCalledTimes(1)
    expect(failedPhotoCount()).toBe(1)
  })

  it('keeps a parked photo after the queue reloads, and Retry can send it again', async () => {
    let refuse = true
    const upload = vi.fn(async () => (refuse ? { error: { statusCode: '400', message: 'Bad Request' } } : { error: null }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    const id = (await listPhotos('org'))[0]!.id
    expect((await listPhotos('org'))[0]!.giveUp).toBe(true)

    stopPhotoSync()
    await startPhotoSync(client, 'org')
    expect(upload).toHaveBeenCalledTimes(1)
    expect(failedPhotoCount()).toBe(1)
    expect((await listPhotos('org'))[0]!.blob).toBeInstanceOf(Blob)

    refuse = false
    await usePhotos().retry(id)
    expect(failedPhotoCount()).toBe(0)
    expect(addPhoto).toHaveBeenCalledTimes(1)
  })

  it('re-sniffs an old queue row whose type the bucket would refuse', async () => {
    const upload = vi.fn(async (_path: string, _blob: Blob, opts: { contentType?: string }) => {
      if (opts.contentType !== 'image/jpeg') return { error: { statusCode: '400', message: 'mime type is not supported' } }
      return { error: null }
    })
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    const { putPhoto } = await import('../../app/utils/photoStore')
    await putPhoto({
      key: 'org/A/old',
      orgId: 'org',
      owner: 'A',
      id: 'old',
      jobId: 'job-1',
      contentType: 'application/octet-stream',
      size: 8,
      takenAt: '2026-12-01T00:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      status: 'queued',
      blob: jpegFile(),
    })
    await startPhotoSync(client, 'org')
    await vi.waitFor(() => expect(addPhoto).toHaveBeenCalledTimes(1))
    expect(upload.mock.calls[0]![2]).toMatchObject({ contentType: 'image/jpeg' })
    expect(failedPhotoCount()).toBe(0)
  })

  it('keeps retrying an auth failure instead of parking it', async () => {
    const upload = vi.fn(async () => ({ error: { status: 401, message: 'JWT expired' } }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    expect((await listPhotos('org'))[0]!.giveUp).toBeFalsy()
    vi.setSystemTime(Date.now() + 16_000)
    await retryFailedPhotos()
    expect(upload).toHaveBeenCalledTimes(2)
    expect(failedPhotoCount()).toBe(1)
  })

  it('Discard is the only path that removes a parked photo', async () => {
    const upload = vi.fn(async () => ({ error: { statusCode: '400', message: 'Bad Request' } }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([jpegFile()], { id: 'job-1' } as Job)
    const parked = (await listPhotos('org'))[0]!
    expect(parked.giveUp).toBe(true)
    await usePhotos().remove({ id: parked.id, status: 'failed' })
    expect(await listPhotos('org')).toEqual([])
    expect(failedPhotoCount()).toBe(0)
  })
})
