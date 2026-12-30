import { callUrl } from '../../app/utils/phone'
import { navigateUrl } from '../../app/utils/myDay'
import {
  addCalendarDays,
  partsInTimeZone,
  readNotificationSettings,
  ymdOf,
  zonedLocalToUtc,
} from '../../shared/utils/customerNotifications'
import { button, emailLayout, esc, isEmail, sendEmail } from './email'
import { failureReason, resultForDelivery } from './jobAssignmentNotify'
import { isHistoricalJob } from './jobFinishedNotify'
import { adminClient } from './team'
import { jobAssigneeIds, jobAssigneeNames } from '../../app/utils/jobAssignees'

/** Morning-of mail goes out at 7:00 in the company timezone. */
export const TECH_MORNING_OF_HOUR = 7
/** Day-before mail goes out at 18:00 in the company timezone. */
export const TECH_DAY_BEFORE_HOUR = 18
/**
 * Day-before stays open for one hour so the 15-minute cron can retry a
 * failed 6:00 PM send. After 19:00, a job created or assigned for tomorrow
 * waits for the morning-of email instead of a late evening send.
 */
export const TECH_DAY_BEFORE_WINDOW_MIN = 60
export const TECH_MORNING_OF = 'tech_morning_of' as const
export const TECH_1H_BEFORE = 'tech_1h_before' as const
export const TECH_DAY_BEFORE = 'tech_day_before' as const
export type TechReminderType = typeof TECH_MORNING_OF | typeof TECH_1H_BEFORE | typeof TECH_DAY_BEFORE

/**
 * Delivery channel for assigned-tech reminders. Email ships now. SMS can
 * plug in here later without changing the cron, windows, or dedupe key.
 */
export const TECH_REMINDER_CHANNEL = 'email' as const
export type TechReminderChannel = typeof TECH_REMINDER_CHANNEL | 'sms'

/** Spec-style cap so one cron run cannot starve sign-in codes. */
export const TECH_REMINDER_RUN_CAP = 40
export const TECH_REMINDER_SEND_GAP_MS = 200
export const TECH_REMINDER_MAX_ATTEMPTS = 3
/** 1-hour-before mail is due once the start is this close, and not yet started. */
export const TECH_1H_BEFORE_MS = 60 * 60 * 1000

export interface TechReminderJob {
  status?: string
  historical?: unknown
  customer?: { name?: string, phone?: string }
  serviceAddress?: string
  description?: string
  notes?: string
  scheduledDate?: string
  arrivalWindow?: string
  assigneeId?: string
  assigneeName?: string
  assigneeIds?: string[]
  assigneeNames?: string[]
  createdAt?: string
  /** When the current assignee was assigned, from job_assignment_alerts. */
  assignedAt?: string
}

export interface TechReminderCounts {
  sent: number
  redirected: number
  skipped: number
  failed: number
}

export interface TechReminderRunResult {
  dayBefore: TechReminderCounts
  morningOf: TechReminderCounts
  oneHourBefore: TechReminderCounts
}

export const emptyTechReminderCounts = (): TechReminderCounts => ({ sent: 0, redirected: 0, skipped: 0, failed: 0 })

export const emptyTechReminderResult = (): TechReminderRunResult => ({
  dayBefore: emptyTechReminderCounts(),
  morningOf: emptyTechReminderCounts(),
  oneHourBefore: emptyTechReminderCounts(),
})

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

const RANGE_SEP = String.raw`(?:-|to)`
const RANGE_RE = new RegExp(
  String.raw`^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*${RANGE_SEP}\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$`,
  'i',
)
const CLOCK_RE = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i

function clockMinutes(hour: number, minute: number, mer: string): number | null {
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || minute < 0 || minute > 59) return null
  if (mer === 'am' || mer === 'pm') {
    if (hour < 1 || hour > 12) return null
    let h = hour % 12
    if (mer === 'pm') h += 12
    return h * 60 + minute
  }
  if (hour < 0 || hour > 23) return null
  // Bare hours 1–6 are afternoon in shop windows ("1–3").
  const h = hour > 0 && hour < 7 ? hour + 12 : hour
  return h * 60 + minute
}

function normalizeWindow(window: unknown): string {
  return String(window ?? '')
    .normalize('NFKC')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Minutes from midnight for a parseable arrival window, or null.
 * Handles the shop presets and free text: "10 AM–12 PM", "10AM-12PM",
 * "8:00 AM – 10:00 AM", "2–4 PM", "12–2 PM", "10–12 PM", "11–1 PM".
 * When only the end names AM/PM, the start keeps that period unless that
 * would put the start at or after the end ("10–12 PM" → 10:00).
 */
export function arrivalStartMinutes(window: unknown): number | null {
  const text = normalizeWindow(window)
  if (!text || !/\d/.test(text)) return null

  const range = RANGE_RE.exec(text)
  if (range) {
    const startH = Number(range[1])
    const startM = Number(range[2] ?? 0)
    const endH = Number(range[4])
    const endM = Number(range[5] ?? 0)
    const startMer = (range[3] ?? '').toLowerCase()
    const endMer = (range[6] ?? '').toLowerCase()
    if (startMer) return clockMinutes(startH, startM, startMer)
    if (!endMer) return clockMinutes(startH, startM, '')
    const same = clockMinutes(startH, startM, endMer)
    const end = clockMinutes(endH, endM, endMer)
    if (same == null) return null
    if (end == null || same < end) return same
    return clockMinutes(startH, startM, endMer === 'pm' ? 'am' : 'pm')
  }

  const clock = CLOCK_RE.exec(text)
  if (!clock) return null
  return clockMinutes(Number(clock[1]), Number(clock[2] ?? 0), (clock[3] ?? '').toLowerCase())
}

/** Job JSON from a jobs row. Accepts the object or a JSON string. */
export function readTechReminderJob(raw: unknown): TechReminderJob {
  let value = raw
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return {} }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as TechReminderJob
}

function hhmmOf(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

/**
 * Stable local start key. A new date or arrival window is a new key, so a
 * reschedule can send again. Missing window uses the date alone.
 */
export function techReminderScheduleKey(job: Pick<TechReminderJob, 'scheduledDate' | 'arrivalWindow'>): string {
  const date = String(job.scheduledDate ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return ''
  const mins = arrivalStartMinutes(job.arrivalWindow)
  return mins == null ? date : `${date}T${hhmmOf(mins)}`
}

/** UTC instant of the arrival-window start in the company timezone, or null. */
export function jobStartUtc(
  timeZone: string,
  job: Pick<TechReminderJob, 'scheduledDate' | 'arrivalWindow'>,
): Date | null {
  const date = String(job.scheduledDate ?? '').trim()
  const mins = arrivalStartMinutes(job.arrivalWindow)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || mins == null) return null
  return zonedLocalToUtc(timeZone, date, hhmmOf(mins))
}

export function todayInZone(at: Date, timeZone: string): string {
  return ymdOf(partsInTimeZone(at, timeZone))
}

export function techTomorrowInZone(at: Date, timeZone: string): string {
  return addCalendarDays(todayInZone(at, timeZone), 1)
}

/** True from 7:00 company time until the job starts (or the local day ends). */
export function inMorningOfWindow(
  at: Date,
  timeZone: string,
  job: Pick<TechReminderJob, 'scheduledDate' | 'arrivalWindow'>,
): boolean {
  const local = partsInTimeZone(at, timeZone)
  if (ymdOf(local) !== String(job.scheduledDate ?? '')) return false
  if (local.hour * 60 + local.minute < TECH_MORNING_OF_HOUR * 60) return false
  const start = jobStartUtc(timeZone, job)
  if (start && at.getTime() >= start.getTime()) return false
  return true
}

/**
 * True in the last hour before start. The cron cadence only decides how
 * close to 60 minutes the first send lands; the log stops a second send.
 */
export function inOneHourBeforeWindow(at: Date, start: Date | null): boolean {
  if (!start) return false
  const until = start.getTime() - at.getTime()
  return until > 0 && until <= TECH_1H_BEFORE_MS
}

/** UTC instant of 18:00 company time on the local calendar day of `at`. */
export function dayBeforeSendStartUtc(at: Date, timeZone: string): Date {
  return zonedLocalToUtc(timeZone, todayInZone(at, timeZone), `${String(TECH_DAY_BEFORE_HOUR).padStart(2, '0')}:00`)
}

function isoAtOrAfter(iso: unknown, start: Date): boolean {
  const ms = Date.parse(String(iso ?? ''))
  return Number.isFinite(ms) && ms >= start.getTime()
}

/**
 * True from 18:00 until 19:00 company time on the evening before the job.
 * A job created, or assigned to the current tech, at or after 18:00 that
 * evening is late: morning-of covers it, so it does not get a delayed
 * day-before mail. The window also closes at 19:00.
 */
export function inDayBeforeWindow(
  at: Date,
  timeZone: string,
  job: Pick<TechReminderJob, 'scheduledDate' | 'createdAt' | 'assignedAt'>,
): boolean {
  if (String(job.scheduledDate ?? '') !== techTomorrowInZone(at, timeZone)) return false
  const local = partsInTimeZone(at, timeZone)
  const now = local.hour * 60 + local.minute
  const open = TECH_DAY_BEFORE_HOUR * 60
  if (now < open || now >= open + TECH_DAY_BEFORE_WINDOW_MIN) return false
  const start = dayBeforeSendStartUtc(at, timeZone)
  if (isoAtOrAfter(job.createdAt, start) || isoAtOrAfter(job.assignedAt, start)) return false
  return true
}

/** Claim key: one send per job, assignee, kind, and scheduled slot. */
export function techReminderDedupeKey(
  job: Pick<TechReminderJob, 'scheduledDate' | 'arrivalWindow' | 'assigneeId' | 'assigneeIds'>,
  type: TechReminderType,
  assigneeId?: string,
): { reminder_type: TechReminderType, scheduled_for: string, assignee_id: string } | null {
  const scheduled_for = techReminderScheduleKey(job)
  const assignee_id = String(assigneeId ?? job.assigneeId ?? '').trim()
  if (!scheduled_for || !assignee_id) return null
  return { reminder_type: type, scheduled_for, assignee_id }
}

export type TechReminderSkip =
  | 'job-gone'
  | 'cancelled'
  | 'historical'
  | 'wrong-status'
  | 'unassigned'
  | 'not-active-member'
  | 'no-email'
  | 'wrong-window'
  | 'type-off'

export function techRemindersEnabled(settings: unknown): boolean {
  const raw = settings && typeof settings === 'object' && !Array.isArray(settings)
    ? (settings as Record<string, unknown>).notifyTechJobReminders
    : undefined
  return raw !== false
}

/** Whether one saved job is owed this reminder. Does not send. */
export function techReminderEligibility(
  row: { deleted?: boolean } | null,
  job: TechReminderJob | null,
  o: {
    type: TechReminderType
    at: Date
    timeZone: string
    assignee: { active: boolean, email: string } | null
    assigneeId?: string
  },
): { ok: true } | { ok: false, reason: TechReminderSkip } {
  if (!row || row.deleted === true || !job) return { ok: false, reason: 'job-gone' }
  if (job.status === 'cancelled') return { ok: false, reason: 'cancelled' }
  if (isHistoricalJob(job)) return { ok: false, reason: 'historical' }
  if (job.status !== 'scheduled') return { ok: false, reason: 'wrong-status' }
  if (o.type === TECH_MORNING_OF) {
    if (!inMorningOfWindow(o.at, o.timeZone, job)) return { ok: false, reason: 'wrong-window' }
  } else if (o.type === TECH_DAY_BEFORE) {
    if (!inDayBeforeWindow(o.at, o.timeZone, job)) return { ok: false, reason: 'wrong-window' }
  } else if (!inOneHourBeforeWindow(o.at, jobStartUtc(o.timeZone, job))) {
    return { ok: false, reason: 'wrong-window' }
  }
  const assigneeId = String(o.assigneeId ?? job.assigneeId ?? '').trim()
  if (!assigneeId) return { ok: false, reason: 'unassigned' }
  if (!jobAssigneeIds(job).includes(assigneeId)) return { ok: false, reason: 'unassigned' }
  if (!o.assignee?.active) return { ok: false, reason: 'not-active-member' }
  if (!isEmail(String(o.assignee.email ?? '').trim())) return { ok: false, reason: 'no-email' }
  return { ok: true }
}

function shortWhen(job: TechReminderJob): string {
  const date = String(job.scheduledDate ?? '')
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  const day = m
    ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toLocaleDateString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    })
    : ''
  const window = oneLine(job.arrivalWindow)
  if (day && window) return `${day}, ${window}`
  return day || window || 'Today'
}

function clockLabel(job: TechReminderJob): string {
  return oneLine(job.arrivalWindow)
}

function reminderSubject(type: TechReminderType, name: string, clock: string): string {
  if (type === TECH_DAY_BEFORE) return (clock ? `Reminder: ${name} tomorrow at ${clock}` : `Reminder: ${name} tomorrow`).slice(0, 200)
  if (type === TECH_MORNING_OF) return (clock ? `Reminder: ${name} today at ${clock}` : `Reminder: ${name} today`).slice(0, 200)
  return (clock ? `Starting in 1 hour: ${name} at ${clock}` : `Starting in 1 hour: ${name}`).slice(0, 200)
}

export function techReminderEmail(o: {
  type: TechReminderType
  business: string
  phone?: string
  website?: string
  jobId: string
  job: TechReminderJob
  origin: string
  assigneeName?: string
}): { subject: string, text: string, html: string } {
  const { job } = o
  const name = oneLine(job.customer?.name) || 'your job'
  const when = shortWhen(job)
  const clock = clockLabel(job)
  const address = oneLine(job.serviceAddress)
  const phone = oneLine(job.customer?.phone)
  const tel = callUrl(phone)
  const work = String(job.description ?? '').trim()
  const notes = String(job.notes ?? '').trim()
  const url = `${o.origin.replace(/\/+$/, '')}/jobs/${encodeURIComponent(o.jobId)}`
  const mapUrl = address ? navigateUrl(address, false) : ''
  const appleUrl = address ? navigateUrl(address, true) : ''
  const who = oneLine(o.assigneeName)

  const subject = reminderSubject(o.type, name, clock)

  const intro = o.type === TECH_DAY_BEFORE
    ? 'This job is on your schedule tomorrow.'
    : o.type === TECH_MORNING_OF
      ? 'This job is on your schedule today.'
      : 'This job starts in about 1 hour.'

  const row = (k: string, v: string) =>
    `<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:8px 0;font-weight:700">${v}</td></tr>`
  const multi = (s: string) => esc(s).replace(/\n/g, '<br>')
  const rows = [
    row('Customer', esc(oneLine(job.customer?.name) || 'Not entered')),
    row('When', esc(when)),
    row('Address', address
      ? `<a href="${esc(mapUrl)}">${esc(address)}</a> <span style="font-weight:400;font-size:13px">(<a href="${esc(appleUrl)}">Apple Maps</a>)</span>`
      : 'Not entered'),
    row('Phone', phone ? (tel ? `<a href="${esc(tel)}">${esc(phone)}</a>` : esc(phone)) : 'Not entered'),
    ...(work ? [row('Work', multi(work))] : []),
    ...(notes ? [row('Notes', multi(notes))] : []),
  ].join('')

  const text = [
    who ? `Hi ${who},` : '',
    intro,
    '',
    `Customer: ${oneLine(job.customer?.name) || 'Not entered'}`,
    `When: ${when}`,
    `Address: ${address || 'Not entered'}${mapUrl ? ` (${mapUrl})` : ''}`,
    `Phone: ${phone || 'Not entered'}`,
    ...(work ? [`Work: ${work}`] : []),
    ...(notes ? [`Notes: ${notes}`] : []),
    '',
    `Open in SquatchFlow: ${url}`,
  ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n')

  return {
    subject,
    text: `${text}\n\nThanks,\n${o.business}`,
    html: emailLayout({
      business: o.business,
      phone: o.phone,
      website: o.website,
      body: `
      ${who ? `<p style="margin:0 0 12px">Hi ${esc(who)},</p>` : ''}
      <p style="margin:0 0 12px">${esc(intro)}</p>
      <table role="presentation" cellspacing="0" cellpadding="0" style="font-size:16px;margin:6px 0 4px">${rows}</table>
      ${button(url, 'Open in SquatchFlow')}`,
    }),
  }
}

type Key = { org_id: string, job_id: string, reminder_type: TechReminderType, scheduled_for: string, assignee_id: string }

async function claim(key: Key): Promise<number> {
  const db = adminClient()
  const nowIso = new Date().toISOString()
  const { data: inserted, error } = await db.from('tech_job_reminders')
    .upsert(
      { ...key, status: 'sending', attempts: 1, claimed_at: nowIso },
      { onConflict: 'org_id,job_id,reminder_type,scheduled_for,assignee_id', ignoreDuplicates: true },
    )
    .select('attempts')
  if (error) throw error
  if (inserted?.length) return 1
  const { data: row } = await db.from('tech_job_reminders').select('status, attempts, claimed_at').match(key).maybeSingle()
  if (!row || row.attempts >= TECH_REMINDER_MAX_ATTEMPTS) return 0
  const stale = row.status === 'sending' && !!row.claimed_at && Date.parse(row.claimed_at) < Date.now() - 10 * 60_000
  if (row.status !== 'pending' && !stale) return 0
  const { data: won } = await db.from('tech_job_reminders')
    .update({ status: 'sending', attempts: row.attempts + 1, claimed_at: nowIso })
    .match(key).eq('status', row.status).eq('attempts', row.attempts)
    .select('attempts')
  return won?.length ? row.attempts + 1 : 0
}

async function mark(key: Key, patch: Record<string, unknown>) {
  await adminClient().from('tech_job_reminders').update(patch).match(key)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface OrgRow { id: string, name: string, settings: Record<string, unknown> | null, qa_sandbox: boolean }
interface MemberRow { user_id: string, email: string, display_name: string, active: boolean }

/**
 * Deliver one reminder on the active channel. Email is wired now; SMS can
 * branch here later without changing callers.
 */
export async function deliverTechReminder(o: {
  channel?: TechReminderChannel
  orgId: string
  qaSandbox: boolean
  toEmail: string
  fromName: string
  replyTo?: string
  mail: { subject: string, text: string, html: string }
}): Promise<{ status: 'sent' | 'redirected' | 'skipped', reason?: string }> {
  const channel = o.channel ?? TECH_REMINDER_CHANNEL
  if (channel !== 'email') return { status: 'skipped', reason: 'channel-not-ready' }
  const sent = await sendEmail({
    orgId: o.orgId,
    qaSandbox: o.qaSandbox,
    to: o.toEmail,
    fromName: o.fromName,
    replyTo: o.replyTo,
    ...o.mail,
  })
  return resultForDelivery(sent.delivery)
}

async function sendDueForOrg(
  org: OrgRow,
  type: TechReminderType,
  at: Date,
  origin: string,
  budget: { left: number },
  counts: TechReminderCounts,
): Promise<'ok' | 'stop'> {
  const settings = readNotificationSettings(org.settings)
  const today = todayInZone(at, settings.timeZone)
  const tomorrow = techTomorrowInZone(at, settings.timeZone)
  const dates = type === TECH_1H_BEFORE ? [today, tomorrow] : type === TECH_DAY_BEFORE ? [tomorrow] : [today]
  const db = adminClient()
  const { data: jobs, error: jobsError } = await db.from('jobs')
    .select('id, data, deleted')
    .eq('org_id', org.id).eq('deleted', false)
    .in('data->>scheduledDate', dates)
    .eq('data->>status', 'scheduled')
  if (jobsError) {
    counts.failed++
    console.error('[cron] tech reminder job lookup failed', { orgId: org.id, type })
    return 'ok'
  }

  const { data: members } = await db.from('members')
    .select('user_id, email, display_name, active')
    .eq('org_id', org.id)
  const byId = new Map(((members ?? []) as MemberRow[]).map(m => [m.user_id, m]))

  const assignedAt = new Map<string, string>()
  if (type === TECH_DAY_BEFORE && (jobs ?? []).length) {
    const ids = ((jobs ?? []) as Array<{ id: string }>).map(j => j.id)
    const { data: alerts, error: alertsError } = await db.from('job_assignment_alerts')
      .select('job_id, assignee_id, created_at')
      .eq('org_id', org.id)
      .in('job_id', ids)
    if (alertsError) {
      counts.failed++
      console.error('[cron] tech reminder assignment lookup failed', { orgId: org.id, type })
      return 'ok'
    }
    for (const alert of (alerts ?? []) as Array<{ job_id: string, assignee_id: string, created_at: string }>) {
      const stamp = `${alert.job_id}\0${alert.assignee_id}`
      const prev = assignedAt.get(stamp)
      if (!prev || alert.created_at > prev) assignedAt.set(stamp, alert.created_at)
    }
  }

  const s = org.settings as { businessName?: string, phone?: string, email?: string, website?: string } | null
  const business = s?.businessName || org.name

  for (const row of (jobs ?? []) as Array<{ id: string, data: unknown, deleted: boolean }>) {
    if (budget.left <= 0) break
    const job = readTechReminderJob(row.data)
    const assigneeIds = jobAssigneeIds(job)
    if (!assigneeIds.length) {
      counts.skipped++
      continue
    }
    for (const assigneeId of assigneeIds) {
      if (budget.left <= 0) break
      if (type === TECH_DAY_BEFORE) {
        job.assignedAt = assignedAt.get(`${row.id}\0${assigneeId}`)
      }
      const member = byId.get(assigneeId)
      const assignee = member
        ? { active: member.active === true, email: String(member.email ?? '') }
        : null
      const gate = techReminderEligibility(row, job, { type, at, timeZone: settings.timeZone, assignee, assigneeId })
      if (!gate.ok) {
        if (gate.reason === 'no-email' || gate.reason === 'not-active-member' || gate.reason === 'unassigned') counts.skipped++
        continue
      }
      const dedupe = techReminderDedupeKey(job, type, assigneeId)
      if (!dedupe) continue
      const key: Key = { org_id: org.id, job_id: row.id, ...dedupe }
      let attempt: number
      try { attempt = await claim(key) } catch { counts.failed++; continue }
      if (!attempt) continue
      budget.left--
      try {
        const names = jobAssigneeNames(job)
        const nameIndex = assigneeIds.indexOf(assigneeId)
        const mail = techReminderEmail({
          type, business, phone: s?.phone, website: s?.website, jobId: row.id, job, origin,
          assigneeName: member?.display_name || names[nameIndex] || job.assigneeName,
        })
        const delivered = await deliverTechReminder({
          orgId: org.id,
          qaSandbox: org.qa_sandbox === true,
          toEmail: String(assignee!.email).trim(),
          fromName: business,
          replyTo: isEmail(s?.email) ? s?.email : undefined,
          mail,
        })
        await mark(key, {
          status: delivered.status,
          outcome: delivered.reason ?? null,
          sent_at: delivered.status === 'skipped' ? null : new Date().toISOString(),
        })
        counts[delivered.status]++
      } catch (e) {
        const reason = failureReason(e)
        if (reason.startsWith('resend-429')) {
          await mark(key, { status: 'pending', attempts: attempt - 1, outcome: reason, claimed_at: null })
          counts.failed++
          return 'stop'
        }
        await mark(key, { status: attempt >= TECH_REMINDER_MAX_ATTEMPTS ? 'failed' : 'pending', outcome: reason, claimed_at: null })
        counts.failed++
        console.error('[cron] tech reminder email failed', { orgId: org.id, jobId: row.id, type, attempt, reason })
      }
      await sleep(TECH_REMINDER_SEND_GAP_MS)
    }
  }
  return 'ok'
}

/**
 * Reconcile day-before, morning-of, and 1-hour-before tech emails. Default on. Counts only.
 */
export async function runTechJobReminders(o: {
  at?: Date
  orgId?: string
  qaSandboxOnly?: boolean
  origin: string
} ): Promise<TechReminderRunResult> {
  const at = o.at ?? new Date()
  const out = emptyTechReminderResult()
  const db = adminClient()
  let q = db.from('organizations').select('id, name, settings, qa_sandbox')
  if (o.orgId) q = q.eq('id', o.orgId)
  if (o.qaSandboxOnly) q = q.eq('qa_sandbox', true)
  const { data: orgs, error } = await q
  if (error) throw Object.assign(new Error('Couldn’t load companies'), { statusCode: 500 })

  const budget = { left: TECH_REMINDER_RUN_CAP }
  for (const org of (orgs ?? []) as OrgRow[]) {
    if (budget.left <= 0) break
    if (o.qaSandboxOnly && org.qa_sandbox !== true) continue
    if (!techRemindersEnabled(org.settings)) {
      out.dayBefore.skipped++
      out.morningOf.skipped++
      out.oneHourBefore.skipped++
      continue
    }
    if (await sendDueForOrg(org, TECH_DAY_BEFORE, at, o.origin, budget, out.dayBefore) === 'stop') return out
    if (budget.left <= 0) break
    if (await sendDueForOrg(org, TECH_MORNING_OF, at, o.origin, budget, out.morningOf) === 'stop') return out
    if (budget.left <= 0) break
    if (await sendDueForOrg(org, TECH_1H_BEFORE, at, o.origin, budget, out.oneHourBefore) === 'stop') return out
  }
  return out
}
