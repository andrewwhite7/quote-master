import { callUrl } from '../../app/utils/phone'
import {
  addCalendarDays,
  minutesOf,
  partsInTimeZone,
  readNotificationSettings,
  ymdOf,
} from '../../shared/utils/customerNotifications'
import { decideCustomerNotification, sendCustomerNotificationEmail } from './customerNotifications'
import { emailLayout, esc, isEmail } from './email'
import { failureReason } from './jobAssignmentNotify'
import { isHistoricalJob } from './jobFinishedNotify'
import { adminClient } from './team'
import { formatJobAssignees } from '../../app/utils/jobAssignees'

export const DAY_BEFORE_KIND = 'day_before' as const
/** Spec §7: at most 40 notification sends in one invocation. */
export const DAY_BEFORE_RUN_CAP = 40
/** Spec §7: at most 5 messages per second, sequential. */
export const DAY_BEFORE_SEND_GAP_MS = 200
export const DAY_BEFORE_MAX_ATTEMPTS = 3
/**
 * Reminders go out only in this many minutes after quiet hours end. A job that
 * is booked for tomorrow after the morning run therefore waits for the next
 * morning, when it is the appointment day and gets no reminder (spec §3.2).
 */
export const DAY_BEFORE_SEND_WINDOW_MIN = 240

export interface DayBeforeJob {
  status?: string
  historical?: unknown
  customer?: { name?: string, email?: string }
  serviceAddress?: string
  description?: string
  scheduledDate?: string
  arrivalWindow?: string
  assigneeName?: string
  assigneeNames?: string[]
  assigneeId?: string
  assigneeIds?: string[]
}

export interface DayBeforeResult {
  sent: number
  redirected: number
  skipped: number
  held: number
  failed: number
}

export const emptyDayBeforeResult = (): DayBeforeResult => ({ sent: 0, redirected: 0, skipped: 0, held: 0, failed: 0 })

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** Tomorrow's YYYY-MM-DD on the company's calendar. */
export function tomorrowInZone(at: Date, timeZone: string): string {
  return addCalendarDays(ymdOf(partsInTimeZone(at, timeZone)), 1)
}

/** True from the moment quiet hours end until the send window closes, company time. */
export function inSendWindow(at: Date, s: { quietHoursStart: string, quietHoursEnd: string, timeZone: string }): boolean {
  const local = partsInTimeZone(at, s.timeZone)
  const now = local.hour * 60 + local.minute
  const since = (now - minutesOf(s.quietHoursEnd) + 1440) % 1440
  return since < DAY_BEFORE_SEND_WINDOW_MIN
}

export type DayBeforeSkip = 'job-gone' | 'cancelled' | 'historical' | 'wrong-status' | 'wrong-date' | 'no-email'

/** Whether one saved job is owed a reminder for `tomorrow`. Does not send. */
export function dayBeforeEligibility(
  row: { deleted?: boolean } | null,
  job: DayBeforeJob | null,
  tomorrow: string,
): { ok: true } | { ok: false, reason: DayBeforeSkip } {
  if (!row || row.deleted === true || !job) return { ok: false, reason: 'job-gone' }
  if (job.status === 'cancelled') return { ok: false, reason: 'cancelled' }
  if (isHistoricalJob(job)) return { ok: false, reason: 'historical' }
  if (job.status !== 'scheduled' && job.status !== 'in_progress') return { ok: false, reason: 'wrong-status' }
  if (job.scheduledDate !== tomorrow) return { ok: false, reason: 'wrong-date' }
  if (!isEmail(String(job.customer?.email ?? '').trim())) return { ok: false, reason: 'no-email' }
  return { ok: true }
}

export function longDate(key: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** Spec §4.2. No prices, no reschedule link. */
export function dayBeforeEmail(o: { business: string, phone?: string, website?: string, job: DayBeforeJob }): { subject: string, text: string, html: string } {
  const { job } = o
  const date = longDate(job.scheduledDate ?? '')
  const name = oneLine(job.customer?.name)
  const phone = oneLine(o.phone)
  const tel = callUrl(phone)
  const rows: Array<[string, string]> = [
    ['Date', date],
    ...(oneLine(job.arrivalWindow) ? [['Arrival window', oneLine(job.arrivalWindow)] as [string, string]] : []),
    ...(formatJobAssignees(job, '') ? [['Technician', formatJobAssignees(job, '')] as [string, string]] : []),
    ...(oneLine(job.serviceAddress) ? [['Address', oneLine(job.serviceAddress)] as [string, string]] : []),
    ...(String(job.description ?? '').trim() ? [['Work', String(job.description).trim()] as [string, string]] : []),
  ]
  const change = phone ? `Need to change this? Call ${phone} or reply to this email.` : 'Need to change this? Reply to this email.'
  const table = rows.map(([k, v]) => `<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:8px 0;font-weight:700">${esc(v).replace(/\n/g, '<br>')}</td></tr>`).join('')
  const changeHtml = phone
    ? `Need to change this? Call ${tel ? `<a href="${esc(tel)}">${esc(phone)}</a>` : esc(phone)} or reply to this email.`
    : 'Need to change this? Reply to this email.'
  return {
    subject: `Reminder: ${o.business} is scheduled tomorrow - ${date}`.slice(0, 200),
    text: `Hi ${name || 'there'},\n\nThis is a reminder that ${o.business} is scheduled to visit tomorrow.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${change}\n\nThanks,\n${o.business}`,
    html: emailLayout({ business: o.business, phone, website: o.website, body: `
      <p style="margin:0 0 12px">Hi ${esc(name || 'there')},</p>
      <p style="margin:0 0 12px">This is a reminder that <strong>${esc(o.business)}</strong> is scheduled to visit tomorrow.</p>
      <table role="presentation" cellspacing="0" cellpadding="0" style="font-size:16px;margin:6px 0 16px">${table}</table>
      <p style="margin:0 0 12px;color:#475467">${changeHtml}</p>
      <p style="margin:0;color:#475467">Thanks,<br>${esc(o.business)}</p>` }),
  }
}

type Key = { org_id: string, job_id: string, kind: typeof DAY_BEFORE_KIND, schedule_key: string }

/**
 * Take ownership of one (company, job, date) reminder. Returns the attempt
 * number, or 0 when another run already sent it, gave up on it, or has it in
 * flight. The primary key makes the insert atomic; a retry of a pending or
 * stale row is a conditional update, so two runs cannot both win.
 */
async function claim(key: Key): Promise<number> {
  const db = adminClient()
  const nowIso = new Date().toISOString()
  const { data: inserted, error } = await db.from('customer_notifications')
    .upsert({ ...key, status: 'sending', attempts: 1, claimed_at: nowIso }, { onConflict: 'org_id,job_id,kind,schedule_key', ignoreDuplicates: true })
    .select('attempts')
  if (error) throw error
  if (inserted?.length) return 1
  const { data: row } = await db.from('customer_notifications').select('status, attempts, claimed_at').match(key).maybeSingle()
  if (!row || row.attempts >= DAY_BEFORE_MAX_ATTEMPTS) return 0
  const stale = row.status === 'sending' && !!row.claimed_at && Date.parse(row.claimed_at) < Date.now() - 10 * 60_000
  if (row.status !== 'pending' && !stale) return 0
  const { data: won } = await db.from('customer_notifications')
    .update({ status: 'sending', attempts: row.attempts + 1, claimed_at: nowIso })
    .match(key).eq('status', row.status).eq('attempts', row.attempts)
    .select('attempts')
  return won?.length ? row.attempts + 1 : 0
}

async function mark(key: Key, patch: Record<string, unknown>) {
  await adminClient().from('customer_notifications').update(patch).match(key)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface OrgRow { id: string, name: string, settings: Record<string, unknown> | null, qa_sandbox: boolean }

/**
 * Reconcile day-before reminders. For each company with the type on, find
 * jobs dated tomorrow in that company's timezone and send once per job per
 * date. Quiet hours and the post-window hours hold everything. Counts only.
 */
export async function runDayBeforeReminders(o: { at?: Date, orgId?: string, qaSandboxOnly?: boolean } = {}): Promise<DayBeforeResult> {
  const at = o.at ?? new Date()
  const out = emptyDayBeforeResult()
  const db = adminClient()
  let q = db.from('organizations').select('id, name, settings, qa_sandbox').eq('settings->>notifyDayBefore', 'true')
  if (o.orgId) q = q.eq('id', o.orgId)
  if (o.qaSandboxOnly) q = q.eq('qa_sandbox', true)
  const { data: orgs, error } = await q
  if (error) throw Object.assign(new Error('Couldn’t load companies'), { statusCode: 500 })

  let budget = DAY_BEFORE_RUN_CAP
  for (const org of (orgs ?? []) as OrgRow[]) {
    if (budget <= 0) break
    if (o.qaSandboxOnly && org.qa_sandbox !== true) continue
    const settings = readNotificationSettings(org.settings)
    const gate = decideCustomerNotification({ settings: org.settings, kind: DAY_BEFORE_KIND, at, qaSandbox: org.qa_sandbox === true })
    if (gate.action === 'skip') { out.skipped++; continue }
    if (gate.action === 'hold' || !inSendWindow(at, settings)) { out.held++; continue }

    const tomorrow = tomorrowInZone(at, settings.timeZone)
    const { data: jobs, error: jobsError } = await db.from('jobs')
      .select('id, data, deleted')
      .eq('org_id', org.id).eq('deleted', false)
      .eq('data->>scheduledDate', tomorrow)
      .in('data->>status', ['scheduled', 'in_progress'])
    if (jobsError) { out.failed++; console.error('[cron] day-before job lookup failed', { orgId: org.id }); continue }

    const s = org.settings as { businessName?: string, phone?: string, email?: string, website?: string } | null
    const business = s?.businessName || org.name
    for (const row of (jobs ?? []) as Array<{ id: string, data: DayBeforeJob, deleted: boolean }>) {
      if (budget <= 0) break
      if (!dayBeforeEligibility(row, row.data, tomorrow).ok) continue
      const key: Key = { org_id: org.id, job_id: row.id, kind: DAY_BEFORE_KIND, schedule_key: tomorrow }
      let attempt: number
      try { attempt = await claim(key) } catch { out.failed++; continue }
      if (!attempt) continue
      budget--
      try {
        const mail = dayBeforeEmail({ business, phone: s?.phone, website: s?.website, job: row.data })
        const sent = await sendCustomerNotificationEmail({
          orgId: org.id, qaSandbox: org.qa_sandbox === true, settings: org.settings, kind: DAY_BEFORE_KIND, at,
          to: String(row.data.customer?.email).trim(),
          subject: mail.subject, text: mail.text, html: mail.html, fromName: business,
          replyTo: isEmail(s?.email) ? s?.email : undefined,
        })
        if (sent.action !== 'send') {
          // Gate flipped between the check and the send. Release without using the attempt.
          await mark(key, { status: 'pending', attempts: attempt - 1, outcome: sent.action === 'hold' ? 'quiet-hours' : sent.reason, claimed_at: null })
          out.held++
          continue
        }
        const delivery = 'delivery' in sent ? sent.delivery : 'sent'
        const status = delivery === 'sent' ? 'sent' : delivery === 'redirected' ? 'redirected' : 'skipped'
        await mark(key, {
          status,
          outcome: status === 'redirected' ? 'qa-redirected' : status === 'skipped' ? 'qa-sandbox' : null,
          sent_at: status === 'skipped' ? null : new Date().toISOString(),
        })
        out[status]++
      } catch (e) {
        const reason = failureReason(e)
        if (reason.startsWith('resend-429')) {
          // Leave pending, do not burn the attempt, stop the run (spec §7).
          await mark(key, { status: 'pending', attempts: attempt - 1, outcome: reason, claimed_at: null })
          out.failed++
          return out
        }
        await mark(key, { status: attempt >= DAY_BEFORE_MAX_ATTEMPTS ? 'failed' : 'pending', outcome: reason, claimed_at: null })
        out.failed++
        console.error('[cron] day-before email failed', { orgId: org.id, jobId: row.id, attempt, reason })
      }
      await sleep(DAY_BEFORE_SEND_GAP_MS)
    }
  }
  return out
}
