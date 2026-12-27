import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cronAuthorized } from '../../server/utils/cronAuth'
import {
  dayBeforeEligibility,
  dayBeforeEmail,
  inSendWindow,
  tomorrowInZone,
} from '../../server/utils/dayBeforeNotify'
import { isNotificationShipped } from '../../shared/utils/customerNotifications'

const Q = { quietHoursStart: '21:00', quietHoursEnd: '08:00', timeZone: 'America/Chicago' }
const job = { status: 'scheduled', scheduledDate: '2026-12-24', customer: { name: 'Pat Lee', email: 'pat@example.com' } }

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('cron auth', () => {
  it('rejects a missing secret, missing header, and wrong header', () => {
    expect(cronAuthorized('Bearer x', undefined)).toBe(false)
    expect(cronAuthorized(undefined, 'x')).toBe(false)
    expect(cronAuthorized('Bearer y', 'x')).toBe(false)
    expect(cronAuthorized('Bearer x', 'x')).toBe(true)
  })
})

describe('tomorrow in company time', () => {
  it('uses the company timezone, not UTC', () => {
    // 02:00 UTC Dec 24 is still Dec 23 evening in Chicago.
    expect(tomorrowInZone(new Date('2026-12-24T02:00:00Z'), 'America/Chicago')).toBe('2026-12-24')
    expect(tomorrowInZone(new Date('2026-12-24T02:00:00Z'), 'Asia/Tokyo')).toBe('2026-12-25')
  })
})

describe('send window', () => {
  it('opens at quiet-hours end and closes four hours later', () => {
    expect(inSendWindow(new Date('2026-12-23T13:59:00Z'), Q)).toBe(false) // 7:59 CST
    expect(inSendWindow(new Date('2026-12-23T14:00:00Z'), Q)).toBe(true) // 8:00 CST
    expect(inSendWindow(new Date('2026-12-23T17:59:00Z'), Q)).toBe(true)
    expect(inSendWindow(new Date('2026-12-23T18:00:00Z'), Q)).toBe(false) // noon: a late booking waits
  })
})

describe('eligibility', () => {
  const t = '2026-12-24'
  it('accepts a scheduled or in-progress job dated tomorrow with an email', () => {
    expect(dayBeforeEligibility({}, job, t)).toEqual({ ok: true })
    expect(dayBeforeEligibility({}, { ...job, status: 'in_progress' }, t)).toEqual({ ok: true })
  })
  it.each([
    ['cancelled', { ...job, status: 'cancelled' }, {}],
    ['historical', { ...job, historical: { source: 'hcp' } }, {}],
    ['wrong-status', { ...job, status: 'completed' }, {}],
    ['wrong-date', { ...job, scheduledDate: '2026-12-23' }, {}],
    ['no-email', { ...job, customer: { name: 'Pat' } }, {}],
    ['job-gone', job, { deleted: true }],
  ])('skips %s', (reason, j, row) => {
    expect(dayBeforeEligibility(row, j, t)).toEqual({ ok: false, reason })
  })
})

describe('email body', () => {
  const mail = dayBeforeEmail({
    business: 'Acme Doors', phone: '(555) 010-0000',
    job: { ...job, arrivalWindow: '8-10 AM', serviceAddress: '1 Main St', assigneeName: 'Sam', description: 'Spring swap' },
  })
  it('has date, window, address, tech, work and the phone', () => {
    expect(mail.subject).toBe('Reminder: Acme Doors is scheduled tomorrow - Thursday, December 24, 2026')
    for (const part of ['8-10 AM', '1 Main St', 'Sam', 'Spring swap', 'Need to change this? Call (555) 010-0000 or reply to this email.']) {
      expect(mail.text).toContain(part)
    }
  })
  it('has no link to reschedule and no prices', () => {
    expect(mail.text).not.toMatch(/https?:\/\/|\$\d/)
    expect(mail.html).not.toMatch(/reschedule/i)
  })
  it('omits the technician when none is set', () => {
    expect(dayBeforeEmail({ business: 'Acme', job }).text).not.toContain('Technician')
  })
})

describe('settings gate', () => {
  it('day-before has a sender', () => expect(isNotificationShipped('day_before')).toBe(true))
})
