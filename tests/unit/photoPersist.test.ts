import { describe, expect, it, vi } from 'vitest'

const { putPhoto } = vi.hoisted(() => ({ putPhoto: vi.fn() }))
vi.mock('../../app/utils/photoStore', () => ({ putPhoto, deletePhoto: vi.fn(), listPhotos: vi.fn() }))
vi.mock('../../app/composables/useStore', () => ({ useStore: vi.fn() }))
vi.mock('../../app/composables/useSession', () => ({ useSession: vi.fn() }))

const record = { id: 'p1', orgId: 'o1', jobId: 'j1', status: 'uploading' } as never

describe('photo local save is best-effort', () => {
  it('swallows an IndexedDB failure so upload and metadata insert continue', async () => {
    const { persist } = await import('../../app/composables/usePhotos')
    putPhoto.mockRejectedValue(new Error('QuotaExceededError'))
    await expect(persist(record)).resolves.toBeUndefined()
    expect(putPhoto).toHaveBeenCalledTimes(1)
  })

  it('also swallows a non-Error rejection (WebKit abort with null tx.error)', async () => {
    const { persist } = await import('../../app/composables/usePhotos')
    putPhoto.mockRejectedValue(null)
    await expect(persist(record)).resolves.toBeUndefined()
  })
})
