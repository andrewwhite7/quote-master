import { describe, expect, it } from 'vitest'
import { ADDRESS_BLUR_CLOSE_MS, ADDRESS_LIST_PEEK_PX, addressFromDetails, addressListBox, addressListContentHeight, addressPickMoved } from '../../app/utils/addressPick'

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
  it('uses the room below the field above the tab bar, without a 280px cap', () => {
    const box = addressListBox({
      fieldTop: 220, fieldBottom: 268, viewportHeight: 844, reservedBottom: 90,
    })
    expect(box.place).toBe('below')
    expect(box.maxHeight).toBe(844 - 90 - 268 - 4)
    expect(box.maxHeight).toBeGreaterThan(280)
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

describe('address suggestion list height', () => {
  const fiveRows = [48, 96, 144, 192, 240]
  const creditBottom = 270

  it('fits all five rows and the credit when the viewport has room', () => {
    expect(addressListContentHeight({
      suggestionBottoms: fiveRows, creditBottom, maxHeight: 480,
    })).toBe(creditBottom)
  })

  it('keeps all five rows visible when only the credit needs a scroll', () => {
    expect(addressListContentHeight({
      suggestionBottoms: fiveRows, creditBottom, maxHeight: 250,
    })).toBe(240)
  })

  it('peeks the next row when a short viewport cannot fit every suggestion', () => {
    const height = addressListContentHeight({
      suggestionBottoms: fiveRows, creditBottom, maxHeight: 210,
    })
    expect(height).toBe(210)
    expect(height).toBeGreaterThan(192)
    expect(height).toBeLessThan(240)
  })

  it('drops the last complete row when leftover space is too small to peek', () => {
    expect(addressListContentHeight({
      suggestionBottoms: fiveRows, creditBottom, maxHeight: 200,
    })).toBe(144 + ADDRESS_LIST_PEEK_PX)
  })
})
