import { describe, expect, it } from 'vitest'
import { ADDRESS_BLUR_CLOSE_MS, addressPickMoved } from '../../app/utils/addressPick'

describe('address suggestion tap (#70)', () => {
  it('waits longer than the iOS click delay before closing the list', () => {
    expect(ADDRESS_BLUR_CLOSE_MS).toBeGreaterThan(300)
  })

  it('treats a small finger wobble as a tap, and a scroll as not a pick', () => {
    expect(addressPickMoved(3, 4)).toBe(false)
    expect(addressPickMoved(0, 20)).toBe(true)
  })
})
