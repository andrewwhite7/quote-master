// Closed days are a company setting (Settings.closedDays, weekday numbers
// 0 = Sunday … 6 = Saturday). Missing means Sundays, so a company that never
// touches the setting keeps the original behavior. An empty list means no
// closed days and no warnings anywhere.
import { describe, expect, it } from 'vitest'
import { closedDaysOf, confirmationDue, invoiceDeletedWithJob, isClosedDay, jobStatusLabel, scheduledLabel, weekdayName } from '../../app/utils/jobs'
import { seedSettings } from '../../app/utils/seed'

const SUNDAY = '2026-12-06'
const MONDAY = '2026-12-07'
const WEDNESDAY = '2026-12-09'

describe('closedDaysOf', () => {
  it('defaults to Sundays when the setting is missing', () => {
    expect(closedDaysOf({})).toEqual([0])
    expect(seedSettings().closedDays).toEqual([0])
  })

  it('returns the company’s own days when set', () => {
    expect(closedDaysOf({ closedDays: [3] })).toEqual([3])
    expect(closedDaysOf({ closedDays: [] })).toEqual([])
  })
})

describe('isClosedDay', () => {
  it('closes Sundays under the default, and only Sundays', () => {
    const days = closedDaysOf({})
    expect(isClosedDay(SUNDAY, days)).toBe(true)
    expect(isClosedDay(MONDAY, days)).toBe(false)
    expect(isClosedDay(WEDNESDAY, days)).toBe(false)
  })

  it('closes a custom day (Wednesday) when the company picks it', () => {
    const days = closedDaysOf({ closedDays: [3] })
    expect(isClosedDay(WEDNESDAY, days)).toBe(true)
    expect(isClosedDay(SUNDAY, days)).toBe(false)
  })

  it('closes nothing when the list is empty', () => {
    expect(isClosedDay(SUNDAY, [])).toBe(false)
    expect(isClosedDay(WEDNESDAY, [])).toBe(false)
  })

  it('never closes an invalid or empty date', () => {
    expect(isClosedDay('', [0])).toBe(false)
    expect(isClosedDay('not-a-date', [0])).toBe(false)
  })
})

describe('weekdayName', () => {
  it('names the weekday of a day key', () => {
    expect(weekdayName(SUNDAY)).toBe('Sunday')
    expect(weekdayName(WEDNESDAY)).toBe('Wednesday')
    expect(weekdayName('')).toBe('')
  })
})

describe('jobStatusLabel', () => {
  it('calls a scheduled job with no date Not scheduled', () => {
    expect(jobStatusLabel({ status: 'scheduled', scheduledDate: '' })).toBe('Not scheduled')
    expect(jobStatusLabel({ status: 'scheduled', scheduledDate: '2026-12-29' })).toBe('Scheduled')
  })
})

describe('scheduledLabel', () => {
  it('joins the day and the arrival window', () => {
    expect(scheduledLabel({ scheduledDate: '2020-03-02', arrivalWindow: '8–10 AM' })).toBe('Mon, Mar 2, 2020, 8–10 AM')
  })
  it('leaves the window off when there is none', () => {
    expect(scheduledLabel({ scheduledDate: '2020-03-02', arrivalWindow: '' })).toBe('Mon, Mar 2, 2020')
  })
})

// "Send confirmation email" on the Schedule sheet is kept on the job until it
// goes out, so it survives being offline and is never sent twice.
describe('confirmationDue', () => {
  const asked = '2026-12-15T19:24:00.000Z'
  it('is due once asked for and not yet sent', () => {
    expect(confirmationDue({ confirmRequested: asked })).toBe(true)
  })
  it('is not due when nothing was asked for', () => {
    expect(confirmationDue({})).toBe(false)
  })
  it('is not due after it was sent at or after the request', () => {
    expect(confirmationDue({ confirmRequested: asked, confirmation: { to: 'a@b.co', at: '2026-12-15T19:25:00.000Z' } })).toBe(false)
  })
  it('an older send does not answer a newer request (a reschedule)', () => {
    expect(confirmationDue({ confirmRequested: asked, confirmation: { to: 'a@b.co', at: '2026-12-14T09:00:00.000Z' } })).toBe(true)
  })
})

describe('invoiceDeletedWithJob (#595)', () => {
  it('treats an invoice deleted with the job as restorable, and an earlier invoice delete as separate', () => {
    expect(invoiceDeletedWithJob('2026-12-30T12:00:10.000Z', '2026-12-30T12:00:12.000Z')).toBe(true)
    expect(invoiceDeletedWithJob('2026-12-30T12:00:10.000Z', '2026-12-29T12:00:10.000Z')).toBe(false)
  })
})
