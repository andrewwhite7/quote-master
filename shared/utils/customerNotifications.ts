/**
 * Per-company customer notification settings and quiet-hours math.
 * Shared by Settings, the settings API, and the server send gate.
 *
 * CEO product decisions (Dec 22, 2026): three automatic email types, all off
 * until an owner/admin turns them on. Job finished includes the Google review
 * button when a review URL is set. There is no separate review-request email.
 */

export const NOTIFICATION_KINDS = ['job_booked', 'day_before', 'job_finished'] as const
export type NotificationKind = typeof NOTIFICATION_KINDS[number]

/**
 * Which kinds have a real sender wired in this release. Settings only shows a
 * live switch for a kind with a sender. Flip `sender` to a file path in the
 * same PR that ships the sender (see tests/unit/customerNotificationSenders.test.ts).
 */
export const NOTIFICATION_SENDERS: Record<NotificationKind, { sender: string | null }> = {
  job_booked: { sender: 'server/api/jobs/confirm.post.ts' },
  day_before: { sender: 'server/utils/dayBeforeNotify.ts' },
  job_finished: { sender: 'server/api/jobs/job-finished.post.ts' },
}

export function isNotificationShipped(kind: NotificationKind): boolean {
  return NOTIFICATION_SENDERS[kind].sender !== null
}

export const DEFAULT_QUIET_HOURS_START = '21:00'
export const DEFAULT_QUIET_HOURS_END = '08:00'
export const DEFAULT_TIME_ZONE = 'America/Chicago'
export const REVIEW_URL_MAX = 500

export const NOTIFICATION_SETTING_KEYS = [
  'notifyJobBooked',
  'notifyDayBefore',
  'notifyJobFinished',
  'notifyTechJobReminders',
  'notifyChannel',
  'quietHoursStart',
  'quietHoursEnd',
  'timeZone',
  'reviewUrl',
] as const

export interface NotificationSettings {
  notifyJobBooked: boolean
  notifyDayBefore: boolean
  notifyJobFinished: boolean
  /** Assigned-tech day-before, morning-of, and 1-hour-before emails. Missing = on. */
  notifyTechJobReminders: boolean
  /** Reserved for #280. v1 writes and reads email only. */
  notifyChannel: Record<NotificationKind, 'email'>
  quietHoursStart: string
  quietHoursEnd: string
  timeZone: string
  reviewUrl: string
}

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  notifyJobBooked: false,
  notifyDayBefore: false,
  notifyJobFinished: false,
  notifyTechJobReminders: true,
  notifyChannel: { job_booked: 'email', day_before: 'email', job_finished: 'email' },
  quietHoursStart: DEFAULT_QUIET_HOURS_START,
  quietHoursEnd: DEFAULT_QUIET_HOURS_END,
  timeZone: DEFAULT_TIME_ZONE,
  reviewUrl: '',
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value)
}

export function isHhMm(value: unknown): value is string {
  return typeof value === 'string' && HHMM.test(value)
}

export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) return false
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date())
    return true
  } catch {
    return false
  }
}

/** Empty is allowed. A non-empty value must be http or https, at most 500 characters. */
export function reviewUrlProblem(value: unknown): string | null {
  if (value == null) return null
  if (typeof value !== 'string') return 'Enter a Google review link that starts with http:// or https://'
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > REVIEW_URL_MAX) return `Keep the review link under ${REVIEW_URL_MAX} characters`
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return 'Enter a Google review link that starts with http:// or https://'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Enter a Google review link that starts with http:// or https://'
  }
  if (!parsed.hostname) return 'Enter a Google review link that starts with http:// or https://'
  return null
}

export function normalizeReviewUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return reviewUrlProblem(trimmed) ? '' : trimmed
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function readChannel(raw: unknown): Record<NotificationKind, 'email'> {
  const src = asRecord(raw)
  const out = { ...DEFAULT_NOTIFICATION_SETTINGS.notifyChannel }
  for (const kind of NOTIFICATION_KINDS) {
    if (src[kind] === 'email') out[kind] = 'email'
  }
  return out
}

/** Missing keys use the product defaults. Invalid timezone or URL falls back safely. */
export function readNotificationSettings(raw: unknown): NotificationSettings {
  const s = asRecord(raw)
  const timeZone = isIanaTimeZone(s.timeZone) ? s.timeZone : DEFAULT_TIME_ZONE
  return {
    notifyJobBooked: s.notifyJobBooked === true,
    notifyDayBefore: s.notifyDayBefore === true,
    notifyJobFinished: s.notifyJobFinished === true,
    notifyTechJobReminders: s.notifyTechJobReminders !== false,
    notifyChannel: readChannel(s.notifyChannel),
    quietHoursStart: isHhMm(s.quietHoursStart) ? s.quietHoursStart : DEFAULT_QUIET_HOURS_START,
    quietHoursEnd: isHhMm(s.quietHoursEnd) ? s.quietHoursEnd : DEFAULT_QUIET_HOURS_END,
    timeZone,
    reviewUrl: normalizeReviewUrl(s.reviewUrl),
  }
}

export function toggleForKind(settings: NotificationSettings, kind: NotificationKind): boolean {
  if (kind === 'job_booked') return settings.notifyJobBooked
  if (kind === 'day_before') return settings.notifyDayBefore
  return settings.notifyJobFinished
}

export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}

export interface ZoneParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

export function partsInTimeZone(at: Date, timeZone: string): ZoneParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
  const bag: Record<string, string> = {}
  for (const part of fmt.formatToParts(at)) {
    if (part.type !== 'literal') bag[part.type] = part.value
  }
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour: Number(bag.hour),
    minute: Number(bag.minute),
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function ymdOf(parts: ZoneParts): string {
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`
}

/** Convert a civil local time in `timeZone` to a UTC Date. */
export function zonedLocalToUtc(timeZone: string, ymd: string, hhmm: string): Date {
  const [year, month, day] = ymd.split('-').map(Number)
  const [hour, minute] = hhmm.split(':').map(Number)
  let utc = Date.UTC(year!, month! - 1, day!, hour!, minute!, 0)
  for (let i = 0; i < 4; i++) {
    const got = partsInTimeZone(new Date(utc), timeZone)
    const wanted = Date.UTC(year!, month! - 1, day!, hour!, minute!, 0)
    const actual = Date.UTC(got.year, got.month - 1, got.day, got.hour, got.minute, 0)
    const delta = wanted - actual
    if (delta === 0) break
    utc += delta
  }
  return new Date(utc)
}

export function addCalendarDays(ymd: string, days: number): string {
  const [year, month, day] = ymd.split('-').map(Number)
  const next = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

/**
 * Quiet hours are start-inclusive and end-exclusive in the company timezone.
 * Overnight windows (21:00–08:00) wrap past midnight. Equal start and end
 * means quiet hours are off.
 */
export function isInQuietHours(at: Date, settings: Pick<NotificationSettings, 'quietHoursStart' | 'quietHoursEnd' | 'timeZone'>): boolean {
  const start = minutesOf(settings.quietHoursStart)
  const end = minutesOf(settings.quietHoursEnd)
  if (start === end) return false
  const local = partsInTimeZone(at, settings.timeZone)
  const now = local.hour * 60 + local.minute
  if (start < end) return now >= start && now < end
  return now >= start || now < end
}

/** Instant when the current quiet-hours window ends, or null when not inside one. */
export function quietHoursEndAt(at: Date, settings: Pick<NotificationSettings, 'quietHoursStart' | 'quietHoursEnd' | 'timeZone'>): Date | null {
  if (!isInQuietHours(at, settings)) return null
  const local = partsInTimeZone(at, settings.timeZone)
  const now = local.hour * 60 + local.minute
  const start = minutesOf(settings.quietHoursStart)
  const end = minutesOf(settings.quietHoursEnd)
  const today = ymdOf(local)
  const endDay = start > end && now >= start ? addCalendarDays(today, 1) : today
  return zonedLocalToUtc(settings.timeZone, endDay, settings.quietHoursEnd)
}

export type NotificationPatch = Partial<Pick<NotificationSettings,
  'notifyJobBooked' | 'notifyDayBefore' | 'notifyJobFinished' | 'notifyTechJobReminders' | 'quietHoursStart' | 'quietHoursEnd' | 'timeZone' | 'reviewUrl'
>>

export function parseNotificationPatch(body: unknown): { ok: true, patch: NotificationPatch } | { ok: false, error: string } {
  const src = asRecord(body)
  const patch: NotificationPatch = {}
  for (const key of ['notifyJobBooked', 'notifyDayBefore', 'notifyJobFinished', 'notifyTechJobReminders'] as const) {
    if (key in src) {
      if (typeof src[key] !== 'boolean') return { ok: false, error: 'Each email switch must be on or off' }
      patch[key] = src[key]
    }
  }
  if ('quietHoursStart' in src) {
    if (!isHhMm(src.quietHoursStart)) return { ok: false, error: 'Quiet hours start must be a time like 21:00' }
    patch.quietHoursStart = src.quietHoursStart
  }
  if ('quietHoursEnd' in src) {
    if (!isHhMm(src.quietHoursEnd)) return { ok: false, error: 'Quiet hours end must be a time like 08:00' }
    patch.quietHoursEnd = src.quietHoursEnd
  }
  if ('timeZone' in src) {
    if (!isIanaTimeZone(src.timeZone)) return { ok: false, error: 'Choose a real timezone' }
    patch.timeZone = src.timeZone
  }
  if ('reviewUrl' in src) {
    const problem = reviewUrlProblem(src.reviewUrl)
    if (problem) return { ok: false, error: problem }
    patch.reviewUrl = typeof src.reviewUrl === 'string' ? src.reviewUrl.trim() : ''
  }
  if (!Object.keys(patch).length) return { ok: false, error: 'Nothing to save' }
  return { ok: true, patch }
}

export function stripNotificationSettings<T extends Record<string, unknown>>(settings: T): T {
  const next = { ...settings }
  for (const key of NOTIFICATION_SETTING_KEYS) delete next[key]
  return next
}
