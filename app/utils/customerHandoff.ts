/**
 * Customer confirmation after an estimate is approved.
 *
 * Copy shows the approved option and its total, plus deposit paid or due.
 * Line prices, supplier names, and payment-provider names never belong here.
 */
import { depositStatus, type DepositFact } from './estimatePresent'
import { money } from './helpers'
import { fromDayKey, isValidDay } from './jobs'

export const UNSCHEDULED_NEXT = "We'll text or call to lock in your time"
export const PAY_DEPOSIT_LABEL = 'Pay deposit'
export const CONFIRMED_LABEL = 'Confirmed'
export const ADD_TO_CALENDAR_LABEL = 'Add to calendar'
export const GOOGLE_CALENDAR_LABEL = 'Google Calendar'
export const APPLE_OUTLOOK_CALENDAR_LABEL = 'Apple Calendar / Outlook (.ics)'
export const GETTING_THERE_LABEL = 'Getting there'
export const RESCHEDULE_HINT = 'Need to reschedule? Call us.'
export const INCLUDES_ADDONS_LABEL = 'Includes add-ons'

const PAY_TOKEN = /^[A-Za-z0-9_-]{16,40}$/
const PROVIDER_OR_SUPPLIER = /\b(stripe|paypal|square|housecall|supplier|liftmaster|chamberlain|clopay)\b/i

export interface PublicHandoff {
  scheduledDate: string
  arrivalWindow: string
  serviceAddress: string
  payPath: string | null
}

export interface CustomerConfirmation {
  option: string
  total: number
  totalLabel: string
  addOnNote: string | null
  deposit: string | null
  depositDue: boolean
  payPath: string | null
  showPayDeposit: boolean
  scheduled: boolean
  confirmedLabel: string | null
  dateLabel: string | null
  windowLabel: string | null
  address: string | null
  next: string
  rescheduleHint: string | null
}

export interface CalendarEventInput {
  title: string
  date: string
  window?: string
  location?: string
  description?: string
  uid?: string
  stamp?: Date
}

function storedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** `/pay/<token>` only when the token looks like a real public pay link. */
export function publicPayPath(token: unknown): string | null {
  return typeof token === 'string' && PAY_TOKEN.test(token) ? `/pay/${token}` : null
}

export function safePayPath(path: unknown): string | null {
  const text = storedText(path)
  if (!text.startsWith('/pay/')) return null
  return publicPayPath(text.slice('/pay/'.length))
}

/**
 * Customer-safe schedule and pay-link fields. Extra job or invoice keys
 * (items, costs, assignee, provider ids) are dropped.
 */
export function publicHandoffFromRecords(input: {
  job?: unknown
  payToken?: unknown
  fallbackAddress?: unknown
}): PublicHandoff {
  const job = input.job && typeof input.job === 'object' ? input.job as Record<string, unknown> : {}
  const cancelled = storedText(job.status) === 'cancelled'
  const date = storedText(job.scheduledDate)
  return {
    scheduledDate: !cancelled && isValidDay(date) ? date : '',
    arrivalWindow: cancelled ? '' : storedText(job.arrivalWindow),
    serviceAddress: storedText(job.serviceAddress) || storedText(input.fallbackAddress),
    payPath: publicPayPath(input.payToken),
  }
}

export function confirmationDateLabel(date: string): string {
  if (!isValidDay(date)) return ''
  return fromDayKey(date).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  })
}

/** Names of chosen add-ons, with no prices. Falls back when only ids are known. */
export function addOnNote(names: unknown, addOnIds?: unknown): string | null {
  const list = Array.isArray(names) ? names.map(storedText).filter(Boolean) : []
  if (list.length) return `Includes ${list.join(', ')}`
  const ids = Array.isArray(addOnIds) ? addOnIds.filter((id): id is string => typeof id === 'string' && !!id.trim()) : []
  return ids.length ? INCLUDES_ADDONS_LABEL : null
}

/**
 * Start and end minutes for a stored arrival window such as "8–10 AM"
 * or "10 AM–12 PM". Null when the window is missing or not a range.
 */
export function arrivalBounds(window: unknown): { startMin: number, endMin: number } | null {
  const text = storedText(window)
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:[–—-]|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i)
  if (!m) return null
  const startAmpm = (m[3] || m[6] || '').toLowerCase()
  const endAmpm = (m[6] || m[3] || '').toLowerCase()
  const startMin = clockMinutes(Number(m[1]), Number(m[2] ?? 0), startAmpm)
  const endMin = clockMinutes(Number(m[4]), Number(m[5] ?? 0), endAmpm)
  if (startMin == null || endMin == null || endMin <= startMin) return null
  return { startMin, endMin }
}

function clockMinutes(hour: number, minute: number, ampm: string): number | null {
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  let h = hour
  if (ampm === 'am' || ampm === 'pm') {
    if (hour < 1 || hour > 12) return null
    h = hour % 12
    if (ampm === 'pm') h += 12
  } else if (hour > 23) {
    return null
  }
  return h * 60 + minute
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function stampUtc(d: Date): string {
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
}

function dayStamp(date: string): string {
  return date.replace(/-/g, '')
}

function clockStamp(date: string, minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return `${dayStamp(date)}T${pad(h)}${pad(m)}00`
}

function nextDayStamp(date: string): string {
  const d = fromDayKey(date)
  d.setDate(d.getDate() + 1)
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

/** RFC 5545 text escape. */
export function icsEscape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

function foldIcs(line: string): string {
  if (line.length <= 75) return line
  const parts = [line.slice(0, 75)]
  let rest = line.slice(75)
  while (rest.length) {
    parts.push(` ${rest.slice(0, 74)}`)
    rest = rest.slice(74)
  }
  return parts.join('\r\n')
}

function eventTimes(input: CalendarEventInput): { start: string, end: string, allDay: boolean } | null {
  if (!isValidDay(input.date)) return null
  const bounds = arrivalBounds(input.window)
  if (!bounds) {
    return { start: dayStamp(input.date), end: nextDayStamp(input.date), allDay: true }
  }
  return {
    start: clockStamp(input.date, bounds.startMin),
    end: clockStamp(input.date, bounds.endMin),
    allDay: false,
  }
}

/** Client-side .ics body for a confirmed visit. Empty when the date is missing. */
export function appointmentIcs(input: CalendarEventInput): string {
  const times = eventTimes(input)
  if (!times) return ''
  const stamp = stampUtc(input.stamp ?? new Date())
  const uid = storedText(input.uid) || `visit-${dayStamp(input.date)}@squatchflow`
  const title = storedText(input.title) || 'Service visit'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SquatchFlow//Appointment//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${icsEscape(uid)}`,
    `DTSTAMP:${stamp}`,
    times.allDay ? `DTSTART;VALUE=DATE:${times.start}` : `DTSTART:${times.start}`,
    times.allDay ? `DTEND;VALUE=DATE:${times.end}` : `DTEND:${times.end}`,
    `SUMMARY:${icsEscape(title)}`,
  ]
  const location = storedText(input.location)
  const description = storedText(input.description)
  if (location) lines.push(`LOCATION:${icsEscape(location)}`)
  if (description) lines.push(`DESCRIPTION:${icsEscape(description)}`)
  lines.push('END:VEVENT', 'END:VCALENDAR')
  return `${lines.map(foldIcs).join('\r\n')}\r\n`
}

/** Google Calendar template URL for the same visit. Empty when the date is missing. */
export function googleCalendarUrl(input: CalendarEventInput): string {
  const times = eventTimes(input)
  if (!times) return ''
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: storedText(input.title) || 'Service visit',
    dates: `${times.start}/${times.end}`,
  })
  const details = storedText(input.description)
  const location = storedText(input.location)
  if (details) params.set('details', details)
  if (location) params.set('location', location)
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}

export function customerConfirmation(input: {
  optionName?: unknown
  total?: unknown
  addOnNames?: unknown
  addOnIds?: unknown
  deposit?: DepositFact | null
  handoff?: PublicHandoff | null
  phone?: unknown
}): CustomerConfirmation {
  const option = storedText(input.optionName) || 'the option you chose'
  const total = typeof input.total === 'number' && Number.isFinite(input.total) ? input.total : 0
  const deposit = depositStatus(input.deposit)
  const due = !!input.deposit && Number.isFinite(input.deposit.due) && input.deposit.due > 0
  const payPath = safePayPath(input.handoff?.payPath)
  const date = storedText(input.handoff?.scheduledDate)
  const scheduled = isValidDay(date)
  const windowLabel = storedText(input.handoff?.arrivalWindow) || null
  const address = storedText(input.handoff?.serviceAddress) || null
  const phone = storedText(input.phone)
  return {
    option,
    total,
    totalLabel: money(total),
    addOnNote: addOnNote(input.addOnNames, input.addOnIds),
    deposit,
    depositDue: due,
    payPath,
    showPayDeposit: due && !!payPath,
    scheduled,
    confirmedLabel: scheduled ? CONFIRMED_LABEL : null,
    dateLabel: scheduled ? confirmationDateLabel(date) : null,
    windowLabel: scheduled ? windowLabel : null,
    address,
    next: scheduled ? '' : UNSCHEDULED_NEXT,
    rescheduleHint: phone ? RESCHEDULE_HINT : null,
  }
}

/** True when customer confirmation copy stays inside the estimate rules. */
export function customerCopyIsSafe(text: string): boolean {
  if (PROVIDER_OR_SUPPLIER.test(text)) return false
  return true
}

export function confirmationCopyBlob(state: CustomerConfirmation): string {
  return [
    state.option,
    state.totalLabel,
    state.addOnNote,
    state.deposit,
    state.next,
    state.confirmedLabel,
    state.dateLabel,
    state.windowLabel,
    state.address,
    state.rescheduleHint,
    state.showPayDeposit ? PAY_DEPOSIT_LABEL : '',
  ].filter(Boolean).join('\n')
}
