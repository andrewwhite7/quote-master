import type { ConfirmationResult, Invoice, Job, JobStatus, PaymentMethod } from './types'
import { itemsTotal } from './helpers'

/** The normal flow, in order. Cancelled is separate. */
export const JOB_FLOW: JobStatus[] = ['scheduled', 'in_progress', 'completed', 'invoiced', 'paid']

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  scheduled: 'Scheduled',
  in_progress: 'In Progress',
  completed: 'Completed',
  invoiced: 'Invoiced',
  paid: 'Paid',
  cancelled: 'Cancelled',
}

/** Status label for one job: a 'scheduled' job with no date yet reads "Not scheduled". */
export const jobStatusLabel = (j: Pick<Job, 'status' | 'scheduledDate'>) =>
  j.status === 'scheduled' && !j.scheduledDate ? 'Not scheduled' : JOB_STATUS_LABEL[j.status]

export const PAYMENT_METHODS: Array<{ id: PaymentMethod, label: string }> = [
  { id: 'card', label: 'Card' },
  { id: 'cash', label: 'Cash' },
  { id: 'check', label: 'Check' },
  { id: 'zelle', label: 'Zelle' },
  { id: 'venmo', label: 'Venmo' },
]
export const methodLabel = (m: PaymentMethod) => PAYMENT_METHODS.find((x) => x.id === m)?.label ?? m

/** Unique payment methods on an invoice, in the order they were recorded. */
export function paidMethodsLabel(methods: Array<PaymentMethod | string | undefined>): string {
  const labels: string[] = []
  for (const method of methods) {
    if (!method) continue
    const label = methodLabel(method as PaymentMethod)
    if (!labels.includes(label)) labels.push(label)
  }
  return labels.join(' + ')
}

export const ARRIVAL_WINDOWS = ['8–10 AM', '10 AM–12 PM', '12–2 PM', '2–4 PM', '4–6 PM']

export const jobTotal = (j: Pick<Job, 'items'>) => itemsTotal(Array.isArray(j?.items) ? j.items : [])

const DONE_STATUSES: ReadonlySet<JobStatus> = new Set(['completed', 'invoiced', 'paid'])

/** True when the job has finished field work (completed, invoiced, or paid). */
export const isDoneJob = (j: Pick<Job, 'status'> | null | undefined) =>
  !!j && DONE_STATUSES.has(j.status)

/**
 * Record startedAt the first time a job moves to in_progress. An existing
 * timestamp is kept so reopen, edit, or a second start cannot clobber it.
 */
export function applyJobStatus(job: Job, next: JobStatus, now = new Date().toISOString()) {
  const previous = job.status
  job.status = next
  job.updatedAt = now
  if (next === 'in_progress' && previous !== 'in_progress' && !job.startedAt) {
    job.startedAt = now
  }
}

/** Keep a previously recorded start if a later save omitted or replaced it. */
export function preserveStartedAt(job: Pick<Job, 'startedAt'>, previous?: string) {
  if (previous) job.startedAt = previous
}

/**
 * Milliseconds on the job: completedAt − startedAt. Only finished jobs with
 * both timestamps, and only when completion is not before the start.
 */
export function jobDurationMs(job: Pick<Job, 'status' | 'startedAt' | 'completedAt'> | null | undefined): number | null {
  if (!job || !isDoneJob(job)) return null
  const start = Date.parse(job.startedAt ?? '')
  const end = Date.parse(job.completedAt ?? '')
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return end - start
}

/** `42m`, `1h 15m`, or `1h`. Missing or invalid durations show an em dash. */
export function formatJobDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  const totalMin = Math.round(ms / 60_000)
  if (totalMin < 60) return `${totalMin}m`
  const hours = Math.floor(totalMin / 60)
  const minutes = totalMin % 60
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`
}

/**
 * Imported Housecall Pro history for display only (never billing). Returns
 * nothing when the job isn't imported or the data is missing/stripped (techs).
 */
export function jobHistorical(j: Pick<Job, 'historical'> | null | undefined) {
  const h = j?.historical
  if (!h || typeof h !== 'object') return null
  const cents = Number(h.totalCents)
  const invoiceNumber = typeof h.invoiceNumber === 'string' ? h.invoiceNumber.trim() : ''
  return { totalCents: Number.isFinite(cents) ? cents : null, invoiceNumber }
}

/** Imported HCP job already completed in history (never needs invoicing here). */
export const isImportedCompleted = (j: Pick<Job, 'status' | 'historical'> | null | undefined) =>
  j?.status === 'completed' && !!j.historical && typeof j.historical === 'object'

/** Belongs under the /jobs Open tab. */
export const isOpenJob = (j: Pick<Job, 'status' | 'historical'>) =>
  j.status !== 'paid' && j.status !== 'cancelled' && !isImportedCompleted(j)

/**
 * Total to show on Owner screens, in dollars. Live line items win; an
 * imported job with no live total falls back to its historical total.
 */
export function jobDisplayTotal(j: Pick<Job, 'items' | 'historical'>) {
  const live = jobTotal(j)
  if (live !== 0) return live
  const cents = jobHistorical(j)?.totalCents
  return cents == null ? live : cents / 100
}

/** YYYY-MM-DD for a date in this device's time zone. */
export function dayKey(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** A YYYY-MM-DD string as a local date (never shifted by time zone). */
export function fromDayKey(key: string) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y!, (m ?? 1) - 1, d ?? 1)
}

export const isValidDay = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key) && !Number.isNaN(fromDayKey(key).getTime())

/** Whether the day is a Sunday (the closed day). */
export const isSunday = (key: string) => isValidDay(key) && fromDayKey(key).getDay() === 0

/** Weekday names by number, 0 = Sunday (same numbering as Date.getDay()). */
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** Closed days for a company that hasn't picked any: Sundays. */
export const DEFAULT_CLOSED_DAYS: readonly number[] = [0]

/** A company's closed days (weekday numbers, 0 = Sunday), default applied. */
export const closedDaysOf = (settings: { closedDays?: number[] }): readonly number[] => settings.closedDays ?? DEFAULT_CLOSED_DAYS

/** Weekday number (0 = Sunday … 6 = Saturday) of a day key, or -1 if invalid. */
export const weekdayOf = (key: string) => isValidDay(key) ? fromDayKey(key).getDay() : -1

/** Whether a day falls on one of the given closed days. */
export const isClosedDay = (key: string, closedDays: readonly number[]) => {
  const d = weekdayOf(key)
  return d >= 0 && closedDays.includes(d)
}

/** 'Sunday' for a day key ('' when the key is not a valid day). */
export const weekdayName = (key: string) => WEEKDAY_NAMES[weekdayOf(key)] ?? ''

/** True when a deleted invoice was removed in the same window as its job. */
export function invoiceDeletedWithJob(jobUpdatedAt: string, invoiceUpdatedAt: string, windowMs = 5 * 60_000) {
  const jobAt = Date.parse(jobUpdatedAt)
  const invAt = Date.parse(invoiceUpdatedAt)
  return Number.isFinite(jobAt) && Number.isFinite(invAt) && Math.abs(jobAt - invAt) <= windowMs
}

export function dayLabel(key: string, today = dayKey()) {
  if (!key) return 'Not scheduled'
  if (key === today) return 'Today'
  const t = fromDayKey(today)
  const tomorrow = new Date(t); tomorrow.setDate(t.getDate() + 1)
  const yesterday = new Date(t); yesterday.setDate(t.getDate() - 1)
  if (key === dayKey(tomorrow)) return 'Tomorrow'
  if (key === dayKey(yesterday)) return 'Yesterday'
  const d = fromDayKey(key)
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(d.getFullYear() !== t.getFullYear() ? { year: 'numeric' } : {}) })
}

/** Rough start time of an arrival window, for sorting a day's jobs. */
export function windowStart(w: unknown) {
  const text = typeof w === 'string' ? w : ''
  const m = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i)
  if (!m) return 24 * 60
  let h = Number(m[1]) % 12
  const ampm = (m[3] ?? text.match(/am|pm/i)?.[0] ?? '').toLowerCase()
  if (ampm === 'pm') h += 12
  else if (!ampm && h < 7) h += 12 // "1–3" means afternoon
  return h * 60 + Number(m[2] ?? 0)
}

/**
 * Splits a free-text arrival window ("8–10 AM", "10 AM–12 PM") into a start
 * and end line for the fixed time rail ("8:00" over "10:00 AM"). Anything
 * that is not a start–end pair falls back to the whole string as the start,
 * flagged `free` so the column can wrap it at a smaller size.
 */
export function splitWindow(w: unknown): { start: string, end: string, free: boolean } {
  const text = (typeof w === 'string' ? w : '').trim()
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(?:am|pm)?\s*(?:[–—-]|to)\s*(\d{1,2})(?::(\d{2}))?\s*(?:am|pm)?$/i)
  if (!m) return { start: text, end: '', free: true }
  const t = (h: string, mm?: string) => `${Number(h)}:${mm ?? '00'}`
  return { start: t(m[1]!, m[2]), end: t(m[3]!, m[4]), free: false }
}

function meridiem(value: string | undefined): string {
  return (value || '').toUpperCase()
}

/**
 * Start meridiem for a window. An explicit AM/PM wins. Otherwise "8–10 AM"
 * keeps AM, "12–2 PM" keeps PM, and a window that crosses noon ("11–1 PM")
 * starts in the morning.
 */
function startMeridiem(startHour: number, endHour: number, startMer: string, endMer: string): string {
  if (startMer) return startMer
  if (!endMer) return ''
  if (endMer === 'PM' && startHour !== 12 && startHour > endHour) return 'AM'
  return endMer
}

/**
 * Time-rail labels for JobRow: bold start with AM/PM, muted end with AM/PM.
 * Free-text windows stay on the start line.
 */
export function timeRail(w: unknown): { start: string, end: string, free: boolean } {
  const text = (typeof w === 'string' ? w : '').trim()
  const parts = splitWindow(text)
  if (parts.free || !parts.end) return parts
  const m = text.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:[–—-]|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i)
  const startMer = startMeridiem(Number(m?.[1]), Number(m?.[4]), meridiem(m?.[3]), meridiem(m?.[6] || m?.[3]))
  const endMer = meridiem(m?.[6] || m?.[3])
  return {
    start: startMer ? `${parts.start} ${startMer}` : parts.start,
    end: endMer ? `${parts.end} ${endMer}` : parts.end,
    free: false,
  }
}

/** One clear arrival window for Next up and other single-line labels. */
export function formatArrivalWindow(w: unknown): string {
  const text = (typeof w === 'string' ? w : '').trim()
  if (!text) return ''
  const parts = timeRail(text)
  if (parts.free || !parts.end) return text
  return `${parts.start}–${parts.end}`
}

/**
 * Whether a job row shows a status. "Scheduled" is expected in a dated group
 * and "Not scheduled" is already the header of its group, so neither repeats.
 */
export const showJobStatus = (j: Pick<Job, 'status' | 'scheduledDate'>) =>
  j.status !== 'scheduled'

export const byWindow = (a: Pick<Job, 'arrivalWindow'>, b: Pick<Job, 'arrivalWindow'>) =>
  windowStart(a?.arrivalWindow) - windowStart(b?.arrivalWindow)

export interface JobGroup { key: string, label: string, jobs: Job[] }

/**
 * Today first, then upcoming days in order, then jobs with no date, then
 * earlier days (most recent first).
 */
export function groupJobs(jobs: Job[], today = dayKey()): JobGroup[] {
  const byDay = new Map<string, Job[]>()
  for (const j of jobs) {
    const k = isValidDay(j.scheduledDate) ? j.scheduledDate : ''
    if (!byDay.has(k)) byDay.set(k, [])
    byDay.get(k)!.push(j)
  }
  const keys = [...byDay.keys()]
  const upcoming = keys.filter((k) => k && k > today).sort()
  const earlier = keys.filter((k) => k && k < today).sort().reverse()
  const order = [...(byDay.has(today) ? [today] : []), ...upcoming, ...(byDay.has('') ? [''] : []), ...earlier]
  return order.map((k) => ({ key: k || 'none', label: dayLabel(k, today), jobs: byDay.get(k)!.sort(byWindow) }))
}

export const invoiceLabel = (n: number) => `INV-${n}`

/** "Fri, Dec 12 · 10 AM–12 PM" for a toast: the date, then the arrival window when there is one. */
export const scheduledLabel = (j: Pick<Job, 'scheduledDate' | 'arrivalWindow'>) =>
  [dayLabel(j.scheduledDate), j.arrivalWindow].filter(Boolean).join(', ')

/** A confirmation email was asked for at schedule time and has not gone out yet. */
export const confirmationDue = (j: Pick<Job, 'confirmRequested' | 'confirmation'>) =>
  !!j.confirmRequested && !(j.confirmation && j.confirmation.at >= j.confirmRequested)

export function confirmationLabel(result: ConfirmationResult | NonNullable<Job['confirmation']>) {
  switch (result.status) {
    case 'sent': return 'Confirmation emailed'
    case 'redirected': return 'Confirmation redirected (test)'
    case 'skipped': return 'Confirmation skipped'
    default: return 'Confirmation requested'
  }
}

export function confirmationDetail(result: NonNullable<Job['confirmation']>) {
  if (result.status === 'skipped') return result.reason
  if (result.status === 'redirected') return 'Customer was not emailed'
  return result.to
}
