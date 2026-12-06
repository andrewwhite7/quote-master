import { describe, expect, it } from 'vitest'
import { uploadedMissingFromState } from '../../app/utils/photoStore'

describe('uploaded photos missing from the store', () => {
  const row = (id: string, status: string, path?: string) => ({ id, status, path })

  it('returns uploaded records that have a file but no store row', () => {
    const missing = uploadedMissingFromState(
      [row('a', 'uploaded', 'org/job/a.jpg'), row('b', 'uploaded', 'org/job/b.jpg'), row('c', 'queued')],
      [{ id: 'a' }],
    )
    expect(missing.map((r) => r.id)).toEqual(['b'])
  })

  it('ignores an uploaded record with no storage path', () => {
    expect(uploadedMissingFromState([row('a', 'uploaded')], [])).toEqual([])
  })
})
