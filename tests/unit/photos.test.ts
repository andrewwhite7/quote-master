import { describe, expect, it } from 'vitest'
import { markRowReady, shouldForgetPhoto, uploadedMissingFromState, uploadsToRequeue } from '../../app/utils/photoStore'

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

  it('marks the row write before an upload is called uploaded', () => {
    const order: string[] = []
    const record = { id: 'p', status: 'uploading', path: undefined as string | undefined, rowPending: false, error: 'x' }
    const tracked = new Proxy(record, {
      set(obj, prop, value) {
        order.push(String(prop))
        return Reflect.set(obj, prop, value)
      },
    })
    markRowReady(tracked, 'org/job/p.jpg')
    expect(order.indexOf('rowPending')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('rowPending')).toBeLessThan(order.indexOf('status'))
    expect(tracked.status).toBe('uploaded')
    expect(uploadedMissingFromState([tracked], []).map((r) => r.id)).toEqual(['p'])
  })

  it('regaining the lock mid-upload does not forget a photo just because the cache was re-read', () => {
    // The record is gone from the in-memory list. That is not a delete.
    expect(shouldForgetPhoto('mid', [])).toBe(false)
    expect(shouldForgetPhoto('mid', [], [])).toBe(false)
    expect(shouldForgetPhoto('mid', ['mid'])).toBe(true)
    expect(shouldForgetPhoto('mid', [], ['mid'])).toBe(true)
  })
})
