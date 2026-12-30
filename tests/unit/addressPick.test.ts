import { describe, expect, it } from 'vitest'
import { ADDRESS_BLUR_CLOSE_MS, addressFromDetails, addressListBox, addressPickMoved } from '../../app/utils/addressPick'

describe('address suggestion tap (#70)', () => {
  it('waits longer than the iOS click delay before closing the list', () => {
    expect(ADDRESS_BLUR_CLOSE_MS).toBeGreaterThan(300)
  })

  it('treats a small finger wobble as a tap, and a scroll as not a pick', () => {
    expect(addressPickMoved(3, 4)).toBe(false)
    expect(addressPickMoved(0, 20)).toBe(true)
  })

  it('keeps the tapped street when place details returns a different one', () => {
    expect(addressFromDetails('123 Main St, Garland City, AR, USA', 'Beasley St, Garland City, AR 71839, USA'))
      .toBe('123 Main St, Garland City, AR, USA')
    expect(addressFromDetails('123 Main St, Garland, TX, USA', '123 Main St, Garland, TX 75040, USA'))
      .toBe('123 Main St, Garland, TX 75040, USA')
  })
})

describe('address suggestion list placement (#593)', () => {
  it('caps the list above the tab bar when there is room below the field', () => {
    const box = addressListBox({
      fieldTop: 220, fieldBottom: 268, viewportHeight: 844, reservedBottom: 90,
    })
    expect(box.place).toBe('below')
    expect(box.maxHeight).toBeLessThanOrEqual(280)
    expect(268 + 4 + box.maxHeight).toBeLessThanOrEqual(844 - 90 + 1)
  })

  it('flips the list above the field when the action bar leaves too little room below', () => {
    const box = addressListBox({
      fieldTop: 620, fieldBottom: 668, viewportHeight: 844, reservedBottom: 160, reservedTop: 56,
    })
    expect(box.place).toBe('above')
    expect(box.maxHeight).toBeGreaterThanOrEqual(96)
  })
})
