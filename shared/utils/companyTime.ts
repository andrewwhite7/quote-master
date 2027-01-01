// Notification and activity timestamps use the company's time zone, not the
// browser's. A QA laptop in Pacific showing 11:05 AM for a 1:05 PM Central
// finish is the bug this closes. Missing or invalid zones fall back to
// America/Chicago, the product default.

import { DEFAULT_TIME_ZONE, isIanaTimeZone } from './customerNotifications'

export function companyTimeZone(value?: string | null): string {
  return isIanaTimeZone(value) ? value : DEFAULT_TIME_ZONE
}

function asDate(iso: string | Date): Date | null {
  const date = iso instanceof Date ? iso : new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

function zoneOpts(timeZone?: string | null): { timeZone: string } {
  return { timeZone: companyTimeZone(timeZone) }
}

/** Clock time in the company zone, e.g. "1:05 PM". */
export function formatCompanyTime(iso: string | Date, timeZone?: string | null): string {
  const date = asDate(iso)
  if (!date) return ''
  return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', ...zoneOpts(timeZone) })
}

/** Date and time in the company zone, e.g. "Dec 31, 2026, 1:05 PM". */
export function formatCompanyDateTime(iso: string | Date, timeZone?: string | null): string {
  const date = asDate(iso)
  if (!date) return ''
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...zoneOpts(timeZone),
  })
}

/** Medium date + short time, e.g. "Dec 31, 2026, 1:05 PM". */
export function formatCompanyStamp(iso: string | Date, timeZone?: string | null): string {
  const date = asDate(iso)
  if (!date) return ''
  return date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', ...zoneOpts(timeZone) })
}

function ymdInZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number)
  const utc = new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + days))
  return utc.toISOString().slice(0, 10)
}

/**
 * Activity line: "today 1:05 PM", "yesterday 1:05 PM", or "Dec 30 1:05 PM",
 * all in the company zone.
 */
export function formatCompanyAgo(iso: string | Date, timeZone?: string | null, now: Date = new Date()): string {
  const date = asDate(iso)
  if (!date) return ''
  const zone = companyTimeZone(timeZone)
  const time = formatCompanyTime(date, zone)
  const day = ymdInZone(date, zone)
  const today = ymdInZone(now, zone)
  if (day === today) return `today ${time}`
  if (day === addDaysYmd(today, -1)) return `yesterday ${time}`
  const short = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: zone })
  return `${short} ${time}`
}

/**
 * Invoice-style event time. Date-only rows omit the clock. The year appears
 * only when it is not the current year in the company zone.
 */
export function formatCompanyEventTime(iso: string | Date, timeZone?: string | null, dateOnly = false, now: Date = new Date()): string {
  const date = asDate(iso)
  if (!date) return ''
  const zone = companyTimeZone(timeZone)
  const yearNow = ymdInZone(now, zone).slice(0, 4)
  const yearThen = ymdInZone(date, zone).slice(0, 4)
  const year = yearThen === yearNow ? undefined : 'numeric'
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year, timeZone: zone })
  if (dateOnly) return day
  const time = formatCompanyTime(date, zone)
  return day + (year ? ' at ' : ', ') + time
}

/** Short month/day + clock, used on job confirmation rows. */
export function formatCompanyMonthDayTime(iso: string | Date, timeZone?: string | null): string {
  const date = asDate(iso)
  if (!date) return ''
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...zoneOpts(timeZone),
  })
}
