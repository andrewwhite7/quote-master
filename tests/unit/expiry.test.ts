import { describe, expect, it } from 'vitest'
import { expiryDate, expiresAt, expiryLabel, isExpired, isPast } from '../../app/utils/expiry'

describe('quote expiry', () => {
  const issued = '2026-12-01T12:00:00.000Z'
  it('is valid for the set number of days', () => {
    expect(expiresAt(issued, 30)).toBe('2026-12-31T12:00:00.000Z')
    expect(isExpired(issued, 30, new Date('2026-12-31T11:59:59Z'))).toBe(false)
    expect(isExpired(issued, 30, new Date('2026-12-31T12:00:01Z'))).toBe(true)
  })
  it('defaults to 30 days when the setting is missing or bad', () => {
    expect(expiryDate(issued, 0).toISOString()).toBe('2026-12-31T12:00:00.000Z')
    expect(expiryDate(issued, -3).toISOString()).toBe('2026-12-31T12:00:00.000Z')
  })
  it('never expires an invalid date', () => {
    expect(isExpired('not a date', 30)).toBe(false)
  })
  it('prints the date the customer sees', () => {
    expect(expiryLabel(issued, 30)).toBe('December 31, 2026')
    expect(isPast('2026-12-31T12:00:00Z', new Date('2027-01-01T00:00:00Z'))).toBe(true)
  })
})
