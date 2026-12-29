// The Jobs row's time column and status rule (issue #147).
import { describe, expect, it } from 'vitest'
import { formatArrivalWindow, showJobStatus, splitWindow, timeRail, windowStart } from '../../app/utils/jobs'

describe('splitWindow', () => {
  it('splits a start-end window', () => {
    expect(splitWindow('8–10 AM')).toEqual({ start: '8:00', end: '10:00', free: false })
    expect(splitWindow('10 AM–12 PM')).toEqual({ start: '10:00', end: '12:00', free: false })
    expect(splitWindow('9:30-11')).toEqual({ start: '9:30', end: '11:00', free: false })
  })
  it('falls back to the whole string', () => {
    expect(splitWindow('Morning')).toEqual({ start: 'Morning', end: '', free: true })
    expect(splitWindow('9 AM')).toEqual({ start: '9 AM', end: '', free: true })
    expect(splitWindow('After 3 PM')).toEqual({ start: 'After 3 PM', end: '', free: true })
    expect(splitWindow('')).toEqual({ start: '', end: '', free: true })
    expect(splitWindow(undefined)).toEqual({ start: '', end: '', free: true })
  })
})

describe('timeRail', () => {
  it('puts AM/PM on both the start and the end', () => {
    expect(timeRail('8–10 AM')).toEqual({ start: '8:00 AM', end: '10:00 AM', free: false })
    expect(timeRail('10 AM–12 PM')).toEqual({ start: '10:00 AM', end: '12:00 PM', free: false })
    expect(timeRail('12–2 PM')).toEqual({ start: '12:00 PM', end: '2:00 PM', free: false })
    expect(timeRail('11–1 PM')).toEqual({ start: '11:00 AM', end: '1:00 PM', free: false })
  })
  it('falls back to the whole string', () => {
    expect(timeRail('Morning')).toEqual({ start: 'Morning', end: '', free: true })
    expect(timeRail('')).toEqual({ start: '', end: '', free: true })
  })
})

describe('formatArrivalWindow', () => {
  it('writes one clear range for Next up and the hero', () => {
    expect(formatArrivalWindow('8–10 AM')).toBe('8:00 AM–10:00 AM')
    expect(formatArrivalWindow('10 AM–12 PM')).toBe('10:00 AM–12:00 PM')
    expect(formatArrivalWindow('Morning')).toBe('Morning')
    expect(formatArrivalWindow('')).toBe('')
  })
})

describe('windowStart', () => {
  it('sorts a missing window last instead of throwing', () => {
    expect(windowStart('8–10 AM')).toBe(8 * 60)
    expect(windowStart('')).toBe(24 * 60)
    expect(windowStart(undefined)).toBe(24 * 60)
  })
})

describe('showJobStatus', () => {
  it('hides the routine scheduled status only', () => {
    expect(showJobStatus({ status: 'scheduled', scheduledDate: '2026-12-09' })).toBe(false)
    expect(showJobStatus({ status: 'scheduled', scheduledDate: '' })).toBe(false)
    for (const status of ['in_progress', 'completed', 'invoiced', 'paid', 'cancelled'] as const)
      expect(showJobStatus({ status, scheduledDate: '2026-12-09' })).toBe(true)
  })
})
