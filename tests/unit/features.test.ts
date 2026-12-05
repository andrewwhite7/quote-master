import { describe, expect, it } from 'vitest'
import { isWarrantyFeature, visibleFeatures } from '../../app/utils/features'

describe('isWarrantyFeature', () => {
  it('matches a bullet that states a warranty term', () => {
    expect(isWarrantyFeature('2-year warranty')).toBe(true)
    expect(isWarrantyFeature('Lifetime warranty on springs')).toBe(true)
    expect(isWarrantyFeature('five-year parts warranty')).toBe(true)
    expect(isWarrantyFeature('6-month warranty')).toBe(true)
    expect(isWarrantyFeature('Labor warranty: 1 year')).toBe(true)
  })

  it('leaves a warranty mention that states no term', () => {
    expect(isWarrantyFeature('Transferable warranty')).toBe(false)
    expect(isWarrantyFeature('Warranty registration included')).toBe(false)
    expect(isWarrantyFeature('Lifetime springs')).toBe(false)
    expect(isWarrantyFeature('2-year springs')).toBe(false)
  })
})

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

  it('hides a term bullet when a badge is set, and keeps a warranty line with no term', () => {
    expect(visibleFeatures({
      warranty: '5-year parts warranty',
      features: [
        '2-year warranty',
        'Lifetime warranty on springs',
        'Transferable warranty',
        'Warranty registration included',
        'New cables',
      ],
    })).toEqual([
      'Transferable warranty',
      'Warranty registration included',
      'New cables',
    ])
  })

  it('keeps a term bullet when no badge is set', () => {
    expect(visibleFeatures({
      features: ['2-year warranty', 'Lifetime warranty on springs', 'Transferable warranty', 'Warranty registration included'],
    })).toEqual([
      '2-year warranty',
      'Lifetime warranty on springs',
      'Transferable warranty',
      'Warranty registration included',
    ])
  })
})
