import { callUrl } from '../../app/utils/phone'
import { navigateUrl } from '../../app/utils/myDay'
import { adminClient } from './team'
import { button, emailLayout, esc, isEmail, sendEmail } from './email'
import { getOrg } from './quotes'
import { jobAssigneeIds } from '../../app/utils/jobAssignees'

// Tells a team member a job was assigned to them. Delivery lives behind
// notifyAssignee(): today it emails; push can be added there later without
// touching the trigger, the endpoint or the send/skip rules.

export interface AssignmentFacts {
  /** Assignees on the saved row today (not what the alert row recorded). */
  currentAssigneeIds: string[]
  /** What the alert row recorded. */
  alertAssigneeId: string
  assignedBy: string | null
  jobFound: boolean
  jobDeleted: boolean
  jobStatus: string
  assignee: { active: boolean, email: string } | null
  assignerRole: 'owner' | 'admin' | 'tech' | null
}

export type AssignmentDecision =
  | { action: 'send' }
  | { action: 'skip', reason: string }

/** The one place that decides whether an assignment gets an email. */
export function decideAssignmentAlert(f: AssignmentFacts): AssignmentDecision {
  if (!f.jobFound || f.jobDeleted) return { action: 'skip', reason: 'job-gone' }
  if (f.jobStatus === 'cancelled') return { action: 'skip', reason: 'cancelled' }
  if (!f.currentAssigneeIds.length) return { action: 'skip', reason: 'unassigned' }
  // Removed again before this row was processed: that newer save speaks for it.
  if (!f.currentAssigneeIds.includes(f.alertAssigneeId)) return { action: 'skip', reason: 'reassigned' }
  if (f.assignedBy && f.assignedBy === f.alertAssigneeId) return { action: 'skip', reason: 'self' }
  if (f.assignerRole === 'tech') return { action: 'skip', reason: 'tech-assigner' }
  if (!f.assignee?.active) return { action: 'skip', reason: 'not-active-member' }
  if (!isEmail(f.assignee.email)) return { action: 'skip', reason: 'no-email' }
  return { action: 'send' }
}

interface JobData {
  customer?: { name?: string, phone?: string }
  serviceAddress?: string
  description?: string
  notes?: string
  scheduledDate?: string
  arrivalWindow?: string
}

function shortDate(key: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

export function assignmentEmail(o: { business: string, jobId: string, job: JobData, origin: string, assigneeName?: string }) {
  const { job } = o
  const name = oneLine(job.customer?.name)
  const date = shortDate(job.scheduledDate ?? '')
  const window = oneLine(job.arrivalWindow)
  const when = date ? (window ? `${date}, ${window}` : date) : 'Not scheduled yet'
  const address = oneLine(job.serviceAddress)
  const phone = oneLine(job.customer?.phone)
  const tel = callUrl(phone)
  const work = String(job.description ?? '').trim()
  const notes = String(job.notes ?? '').trim()
  const url = `${o.origin.replace(/\/+$/, '')}/jobs/${encodeURIComponent(o.jobId)}`
  // Google's link opens on iPhone and Android; the recipient's device is unknown here.
  const mapUrl = navigateUrl(address, false)
  const appleUrl = navigateUrl(address, true)

  const parts = [name, date].filter(Boolean)
  const subject = (parts.length ? `New job assigned to you: ${parts.join(', ')}` : 'New job assigned to you').slice(0, 200)

  const row = (k: string, v: string) => `<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:8px 0;font-weight:700">${v}</td></tr>`
  const multi = (s: string) => esc(s).replace(/\n/g, '<br>')
  const rows = [
    row('Customer', esc(name || 'Not entered')),
    row('When', esc(when)),
    row('Address', address
      ? `<a href="${esc(mapUrl)}">${esc(address)}</a> <span style="font-weight:400;font-size:13px">(<a href="${esc(appleUrl)}">Apple Maps</a>)</span>`
      : 'Not entered'),
    row('Phone', phone ? (tel ? `<a href="${esc(tel)}">${esc(phone)}</a>` : esc(phone)) : 'Not entered'),
    ...(work ? [row('Work', multi(work))] : []),
    ...(notes ? [row('Notes', multi(notes))] : []),
  ].join('')
  const text = [
    `Customer: ${name || 'Not entered'}`,
    `When: ${when}`,
    `Address: ${address || 'Not entered'}${address ? ` (${mapUrl})` : ''}`,
    `Phone: ${phone || 'Not entered'}`,
    ...(work ? [`Work: ${work}`] : []),
    ...(notes ? [`Notes: ${notes}`] : []),
  ].join('\n')

  return {
    subject,
    text: `${o.assigneeName ? `Hi ${oneLine(o.assigneeName)},\n\n` : ''}A job was assigned to you.\n\n${text}\n\nOpen job: ${url}`,
    html: emailLayout({ business: o.business, body: `
      ${o.assigneeName ? `<p style="margin:0 0 12px">Hi ${esc(oneLine(o.assigneeName))},</p>` : ''}
      <p style="margin:0 0 12px">A job was assigned to you.</p>
      <table role="presentation" cellspacing="0" cellpadding="0" style="font-size:16px;margin:6px 0 4px">${rows}</table>
      ${button(url, 'Open job')}` }),
  }
}

export interface NotifyResult { status: 'sent' | 'redirected' | 'skipped', reason?: string }

/** Map what sendEmail reported to the status stored on the alert row. */
export function resultForDelivery(delivery: 'sent' | 'skipped' | 'redirected'): NotifyResult {
  if (delivery === 'sent') return { status: 'sent' }
  if (delivery === 'redirected') return { status: 'redirected', reason: 'qa-redirected' }
  return { status: 'skipped', reason: 'qa-sandbox-no-redirect' }
}

/**
 * A short label for why a send failed. Only fixed words and numbers: never a
 * key, an address, or text from the provider's message.
 */
export function failureReason(e: unknown): string {
  const x = e as { name?: string, statusCode?: number, message?: string, data?: { resendStatus?: number, resendName?: string } } | null
  if (x?.data?.resendStatus) return `resend-${x.data.resendStatus}${x.data.resendName ? `-${x.data.resendName}` : ''}`
  if (x?.name === 'TimeoutError' || x?.name === 'AbortError') return 'resend-timeout'
  if (x?.statusCode === 500 && /isn.t set up/.test(x.message ?? '')) return 'email-not-configured'
  if (x?.statusCode === 404) return 'company-not-found'
  const name = String(x?.name ?? 'Error').replace(/[^A-Za-z]/g, '').slice(0, 30) || 'Error'
  return `error-${name}${x?.statusCode ? `-${x.statusCode}` : ''}`.slice(0, 60)
}

/**
 * Load the saved job and the people involved, apply the rules, deliver.
 * Throws when delivery fails so the caller can retry the alert row.
 * Everything is read by (org_id, id) from the database; `origin` is the app's
 * own origin, never client input.
 */
export async function notifyAssignee(o: { orgId: string, jobId: string, assigneeId: string, assignedBy: string | null, origin: string }): Promise<NotifyResult> {
  const db = adminClient()
  const { data: job } = await db.from('jobs').select('data, deleted').eq('org_id', o.orgId).eq('id', o.jobId).maybeSingle()
  const data = (job?.data ?? {}) as JobData & { assigneeId?: string, assigneeIds?: string[], status?: string }
  const [{ data: assignee }, { data: assigner }] = await Promise.all([
    db.from('members').select('email, display_name, active').eq('org_id', o.orgId).eq('user_id', o.assigneeId).maybeSingle(),
    o.assignedBy
      ? db.from('members').select('role').eq('org_id', o.orgId).eq('user_id', o.assignedBy).maybeSingle()
      : Promise.resolve({ data: null }),
  ])
  const decision = decideAssignmentAlert({
    currentAssigneeIds: jobAssigneeIds(data),
    alertAssigneeId: o.assigneeId,
    assignedBy: o.assignedBy,
    jobFound: !!job,
    jobDeleted: job?.deleted === true,
    jobStatus: String(data.status ?? ''),
    assignee: assignee ? { active: assignee.active === true, email: String(assignee.email ?? '') } : null,
    assignerRole: (assigner?.role as 'owner' | 'admin' | 'tech' | undefined) ?? null,
  })
  if (decision.action === 'skip') return { status: 'skipped', reason: decision.reason }

  const org = await getOrg(o.orgId)
  const mail = assignmentEmail({ business: org.business, jobId: o.jobId, job: data, origin: o.origin, assigneeName: assignee?.display_name })
  const sent = await sendEmail({
    orgId: o.orgId, qaSandbox: org.qaSandbox, to: String(assignee!.email), fromName: org.business,
    replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
    ...mail,
  })
  return resultForDelivery(sent.delivery)
}
