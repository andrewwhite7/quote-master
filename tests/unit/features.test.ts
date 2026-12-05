import { describe, expect, it } from 'vitest'
import { visibleFeatures } from '../../app/utils/features'

describe('visibleFeatures', () => {
  const bullets = ['Matched pair of springs', '2-year warranty', 'Full safety test']

  it('keeps a warranty bullet when the option has no badge yet', () => {
    expect(visibleFeatures({ features: bullets })).toEqual(bullets)
    expect(visibleFeatures({ warranty: '   ', features: bullets })).toEqual(bullets)
  })

  it('drops warranty bullets once the badge is set, and keeps the other lines', () => {
    expect(visibleFeatures({ warranty: '5-year warranty', features: bullets })).toEqual([
      'Matched pair of springs',
      'Full safety test',
    ])
  })

  it('drops a bullet that only restates the same term the badge shows', () => {
    expect(visibleFeatures({
      warranty: '5-year spring warranty',
      features: ['5-year spring warranty', 'New cables'],
    })).toEqual(['New cables'])
  })

  it('ignores blank lines', () => {
    expect(visibleFeatures({ warranty: 'Lifetime spring warranty', features: ['', '  ', 'Safety test'] })).toEqual(['Safety test'])
  })
})
