import { describe, expect, it } from 'vitest'
import { draftEvidenceLines } from '../../app/utils/draftEvidence'

describe('draft evidence lines', () => {
  it('says how many accepted quotes the items were seen on, and which tier was picked', () => {
    expect(draftEvidenceLines({
      quotes: { acceptedTogether: 7, sentTogether: 2, pickedTier: 'Better', pickedCount: 7 },
      jobs: [{ id: 'job-fake' }],
    })).toEqual([
      'Seen together on 7 accepted quotes.',
      'Also seen together on 2 sent quotes.',
      'Customers picked Better on 7 accepted quotes.',
      'Seen together on 1 imported job.',
    ])
  })

  it('uses the singular when one quote or one imported job is the whole story', () => {
    expect(draftEvidenceLines({
      quotes: { acceptedTogether: 1, sentTogether: 0, pickedTier: 'Good', pickedCount: 1 },
    })).toEqual([
      'Seen together on 1 accepted quote.',
      'Customers picked Good on 1 accepted quote.',
    ])
    expect(draftEvidenceLines({ jobs: [{ id: 'job-fake' }] })).toEqual([
      'Seen together on 1 imported job.',
    ])
  })
})