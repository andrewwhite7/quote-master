import type { ConfirmationResult } from '../../../app/utils/types'
import { callUrl } from '../../../app/utils/phone'
import { formatJobAssignees } from '../../../app/utils/jobAssignees'

// Booking confirmation email: date, arrival window and service address.
// Reads the job from the database (the app uploads it first), so what the
// customer gets is what's saved.
//
// Body: { orgId, jobId }  →  ConfirmationResult
interface JobData {
  status?: string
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

function longDate(key: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!m) return ''
  // UTC in and out, so the day can't shift with the server's time zone.
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, jobId?: string }>(event)
  const { orgId, jobId } = body ?? {}
  if (!isUuid(orgId) || typeof jobId !== 'string' || !jobId || jobId.length > 64) throw createError({ statusCode: 400, statusMessage: 'Missing job' })
  const { user } = await caller(event, orgId)
  const db = adminClient()
  const { data: row } = await db.from('jobs').select('data, deleted').eq('org_id', orgId).eq('id', jobId).maybeSingle()
  if (!row || row.deleted) throw createError({ statusCode: 409, statusMessage: 'This job hasn’t finished saving yet. Try again in a moment.' })
  const job = row.data as JobData
  const to = String(job.customer?.email ?? '').trim()
  if (!isEmail(to)) {
    return { status: 'skipped', reason: to ? 'Invalid customer email' : 'No customer email' } satisfies ConfirmationResult
  }
  const date = longDate(job.scheduledDate ?? '')
  if (!date) throw createError({ statusCode: 400, statusMessage: 'Pick a date for the job first' })
  if (job.status === 'cancelled') throw createError({ statusCode: 400, statusMessage: 'This job is cancelled' })

  const org = await getOrg(orgId)
  const name = (job.customer?.name ?? '').trim()
  const when = job.arrivalWindow?.trim()
  const where = job.serviceAddress?.trim()
  const tech = formatJobAssignees(job, '')
  const rows: Array<[string, string]> = [
    ['Date', date],
    ...(when ? [['Arrival window', when] as [string, string]] : []),
    ...(tech ? [['Technician', tech] as [string, string]] : []),
    ...(where ? [['Address', where] as [string, string]] : []),
    ...(job.description?.trim() ? [['Work', job.description.trim()] as [string, string]] : []),
  ]
  const table = rows.map(([k, v]) => `<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:8px 0;font-weight:700">${esc(v)}</td></tr>`).join('')
  const phone = org.settings.phone ?? ''
  const tel = callUrl(phone)
  const mailed = await sendEmail({
    orgId, qaSandbox: org.qaSandbox, to, fromName: org.business, replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
    subject: `You're booked with ${org.business} - ${date}`,
    text: `Hi ${name || 'there'},\n\nYou're booked with ${org.business}.\n\n${rows.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nWe'll call if anything changes.${phone ? ` Questions? Call ${phone}.` : ''}\n\nThanks,\n${org.business}`,
    html: emailLayout({ business: org.business, phone, website: org.settings.website, body: `
      <p style="margin:0 0 12px">Hi ${esc(name || 'there')},</p>
      <p style="margin:0 0 12px">You're booked with <strong>${esc(org.business)}</strong>.</p>
      <table role="presentation" cellspacing="0" cellpadding="0" style="font-size:16px;margin:6px 0 16px">${table}</table>
      <p style="margin:0 0 12px;color:#475467">We'll call if anything changes.${phone ? ` Questions? Call ${tel ? `<a href="${esc(tel)}">${esc(phone)}</a>` : esc(phone)}.` : ''}</p>
      <p style="margin:0;color:#475467">Thanks,<br>${esc(org.business)}</p>` }),
  })
  console.info(`[jobs] confirmation ${mailed.delivery}`, { orgId, jobId, by: user.id })
  if (mailed.delivery === 'skipped') {
    return { status: 'skipped', reason: 'QA Sandbox has no email redirect configured' } satisfies ConfirmationResult
  }
  return { status: mailed.delivery, to } satisfies ConfirmationResult
})
