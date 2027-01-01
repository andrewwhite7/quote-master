import { describe, expect, it } from 'vitest'
import {
  companyTimeZone,
  formatCompanyAgo,
  formatCompanyDateTime,
  formatCompanyEventTime,
  formatCompanyTime,
} from '../../shared/utils/companyTime'

// 1:05 PM Central on 31 Dec 2026 is 19:05 UTC (CST, UTC-6).
const FINISH = '2026-12-31T19:05:00.000Z'

describe('company time zone stamps (#613)', () => {
  it('falls back to America/Chicago when the zone is missing or invalid', () => {
    expect(companyTimeZone(undefined)).toBe('America/Chicago')
    expect(companyTimeZone('Not/AZone')).toBe('America/Chicago')
    expect(companyTimeZone('America/Denver')).toBe('America/Denver')
  })

  it('shows 1:05 PM Central for a 19:05 UTC finish, not Pacific 11:05 AM', () => {
    expect(formatCompanyTime(FINISH, 'America/Chicago')).toBe('1:05 PM')
    expect(formatCompanyTime(FINISH, 'America/Los_Angeles')).toBe('11:05 AM')
    expect(formatCompanyDateTime(FINISH, 'America/Chicago')).toMatch(/1:05 PM/)
    expect(formatCompanyDateTime(FINISH, 'America/Chicago')).not.toMatch(/11:05/)
  })

  it('formats activity and invoice event times in the company zone', () => {
    const now = new Date('2026-12-31T20:00:00.000Z')
    expect(formatCompanyAgo(FINISH, 'America/Chicago', now)).toBe('today 1:05 PM')
    expect(formatCompanyEventTime(FINISH, 'America/Chicago', false, now)).toBe('Dec 31, 1:05 PM')
  })
})
