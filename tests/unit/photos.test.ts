import { describe, expect, it } from 'vitest'
import { uploadedMissingFromState, uploadsToRequeue } from '../../app/utils/photoStore'

describe('photo handoff', () => {
  const row = (id: string, status: string, extra: { path?: string, rowPending?: boolean } = {}) => ({ id, status, ...extra })

  it('adopts only an uploaded file whose row was never saved', () => {
    const missing = uploadedMissingFromState(
      [
        row('a', 'uploaded', { path: 'org/job/a.jpg', rowPending: true }),
        row('b', 'uploaded', { path: 'org/job/b.jpg' }),
        row('c', 'uploaded', { path: 'org/job/c.jpg', rowPending: true }),
        row('d', 'queued'),
      ],
      [{ id: 'c' }],
    )
    expect(missing.map((r) => r.id)).toEqual(['a'])
  })

  it('does not re-add a deleted photo that is still in IndexedDB', () => {
    const rows = [row('gone', 'uploaded', { path: 'org/job/gone.jpg' })]
    expect(uploadedMissingFromState(rows, [])).toEqual([])
    expect(uploadedMissingFromState(
      [row('gone', 'uploaded', { path: 'org/job/gone.jpg', rowPending: true })],
      [],
      ['gone'],
    )).toEqual([])
  })

  it('re-queues an upload that was in flight, except ids deleted here', () => {
    const rows = [row('mid', 'uploading'), row('gone', 'uploading'), row('done', 'uploaded', { path: 'p', rowPending: true })]
    expect(uploadsToRequeue(rows, ['gone']).map((r) => r.id)).toEqual(['mid'])
  })
})
