import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Job } from '../../app/utils/types'

// #204: the real addFiles -> commitFiles -> pump path, with a user switch while
// the upload is still running. No owner is set by hand: commitFiles must stamp
// it, or the pump's write after the upload lands in the new person's queue.

const addPhoto = vi.fn()
vi.mock('../../app/composables/useStore', () => ({
  useStore: () => ({ state: { photos: [] }, sync: { tombstoneIds: () => [] as string[] }, addPhoto }),
}))
vi.mock('../../app/composables/useSession', () => ({
  useSession: () => ({ session: { member: { orgId: 'org' } } }),
}))

import { listPhotos, resetPhotoStoreForTests, setPhotoOwner } from '../../app/utils/photoStore'
import { failedPhotoCount, photoPumpSettled, retryFailedPhotos, startPhotoSync, stopPhotoSync, usePhotos } from '../../app/composables/usePhotos'
import { photoTick, resetWriteGate, setWriteHolding } from '../../app/utils/writeGate'

afterEach(() => {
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

    const file = new File(['x'], 'p.jpg', { type: 'image/jpeg' })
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

    await usePhotos().addFiles([new File(['x'], 'p.jpg', { type: 'image/jpeg' })], { id: 'job-1' } as Job)
    expect(failedPhotoCount()).toBe(1)

    up = true
    await retryFailedPhotos()
    expect(failedPhotoCount()).toBe(0)
    expect(addPhoto).toHaveBeenCalledTimes(1)
  })

  it('the 15 s timer tick retries a failed photo without "online" firing', async () => {
    let up = false
    const upload = vi.fn(async () => (up ? { error: null } : { error: new Error('network') }))
    const client = { storage: { from: () => ({ upload, remove: async () => ({ error: null }) }) } } as unknown as SupabaseClient
    vi.stubGlobal('useSupabaseClient', () => client)
    setPhotoOwner('A')
    setWriteHolding(true)
    await startPhotoSync(client, 'org')
    await usePhotos().addFiles([new File(['x'], 'p.jpg', { type: 'image/jpeg' })], { id: 'job-1' } as Job)
    expect(failedPhotoCount()).toBe(1)

    up = true
    photoTick()
    await vi.waitFor(() => expect(failedPhotoCount()).toBe(0))
  })
})
