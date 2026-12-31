import { isCustomerId, mintPortalLink, portalAccessOk, portalSecret, tokenForRow, type PortalLinkRow } from './customerPortal'
import { decideCustomerNotification, sendCustomerNotificationEmail } from './customerNotifications'
import { button, emailLayout, esc, isEmail, usd } from './email'
import { failureReason } from './jobAssignmentNotify'
import { newToken } from './links'
import { getOrg } from './quotes'
import { orgPaymentRoute } from './stripeConnect'
import { publicInvoice, toCents, type PublicInvoice } from './stripe'
import { adminClient } from './team'
import { readNotificationSettings } from '../../shared/utils/customerNotifications'
import { formatJobAssignees } from '../../app/utils/jobAssignees'

export const JOB_FINISHED_KIND = 'job_finished' as const
export const FINISHED_STATUSES = ['completed', 'invoiced', 'paid'] as const
export const REVIEW_BUTTON_LABEL = 'Leave a Google review'
export const WARRANTY_BUTTON_LABEL = 'View your warranty'
/** Cap one delivery run so notification mail cannot starve sign-in codes. */
export const JOB_FINISHED_RUN_CAP = 40

export interface JobFinishedItem {
  name: string
  qty: number
}

export interface JobFinishedJob {
  status?: string
  historical?: unknown
  customer?: { name?: string, email?: string }
  customerId?: string
  serviceAddress?: string
  description?: string
  items?: Array<{ name?: string, qty?: number, price?: number, cost?: number, supplier?: string, supplierName?: string }>
  assigneeName?: string
  assigneeNames?: string[]
  assigneeId?: string
  assigneeIds?: string[]
  invoiceId?: string
}

export interface JobFinishedInvoiceMail {
  number: number
  items: JobFinishedItem[]
  total: number
  paidTotal: number
  balance: number
  paid: boolean
  deposit: { amount: number, due: number } | null
  payUrl: string
  canPay: boolean
}

export interface JobFinishedMailInput {
  business: string
  phone?: string
  website?: string
  customerName: string
  description?: string
  items: JobFinishedItem[]
  assigneeName?: string
  serviceAddress?: string
  warrantyUrl?: string
  invoice?: JobFinishedInvoiceMail
  reviewUrl?: string
}

export type JobFinishedSkipReason =
  | 'job-gone'
  | 'cancelled'
  | 'historical'
  | 'not-finished'
  | 'no-email'
  | 'type-off'
  | 'qa-sandbox'

export type JobFinishedDecision =
  | { action: 'skip', reason: JobFinishedSkipReason }
  | { action: 'hold', until: string, reason: 'quiet-hours' }
  | { action: 'send' }

export interface JobFinishedFacts {
  jobFound: boolean
  jobDeleted: boolean
  job: JobFinishedJob | null
  settings: unknown
  qaSandbox: boolean
  at?: Date
  redirectTo?: string
}

const oneLine = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

export function isFinishedStatus(status: unknown): boolean {
  return typeof status === 'string' && (FINISHED_STATUSES as readonly string[]).includes(status)
}

export function isHistoricalJob(job: { historical?: unknown } | null | undefined): boolean {
  return !!job?.historical && typeof job.historical === 'object'
}

export function customerFirstName(name: unknown): string {
  return oneLine(name).split(/\s+/)[0] || ''
}

export function workItems(items: JobFinishedJob['items']): JobFinishedItem[] {
  if (!Array.isArray(items)) return []
  return items
    .map((item) => ({ name: oneLine(item?.name), qty: Number(item?.qty) || 0 }))
    .filter((item) => item.name)
}

export function invoiceCanPay(inv: Pick<PublicInvoice, 'status' | 'balance'>, paymentKind: string): boolean {
  return inv.status !== 'paid' && paymentKind !== 'none' && toCents(inv.balance) >= 50
}

export function payButtonLabel(inv: Pick<JobFinishedInvoiceMail, 'balance' | 'deposit'>): string {
  const payNow = inv.deposit && inv.deposit.due > 0 ? Math.min(inv.deposit.due, inv.balance) : inv.balance
  return inv.deposit && inv.deposit.due > 0 ? `Pay deposit ${usd(payNow)}` : `Pay ${usd(inv.balance)}`
}

/** Skip / hold / send for one saved job. Does not send mail. */
export function decideJobFinished(facts: JobFinishedFacts): JobFinishedDecision {
  if (!facts.jobFound || facts.jobDeleted || !facts.job) return { action: 'skip', reason: 'job-gone' }
  if (facts.job.status === 'cancelled') return { action: 'skip', reason: 'cancelled' }
  if (isHistoricalJob(facts.job)) return { action: 'skip', reason: 'historical' }
  if (!isFinishedStatus(facts.job.status)) return { action: 'skip', reason: 'not-finished' }
  const to = String(facts.job.customer?.email ?? '').trim()
  if (!isEmail(to)) return { action: 'skip', reason: 'no-email' }
  const gate = decideCustomerNotification({
    settings: facts.settings,
    kind: JOB_FINISHED_KIND,
    at: facts.at,
    qaSandbox: facts.qaSandbox,
    redirectTo: facts.redirectTo,
  })
  if (gate.action === 'skip') {
    if (gate.reason === 'qa-sandbox') return { action: 'skip', reason: 'qa-sandbox' }
    return { action: 'skip', reason: 'type-off' }
  }
  if (gate.action === 'hold') return gate
  return { action: 'send' }
}

function itemLine(item: JobFinishedItem): string {
  return item.qty !== 1 ? `${item.name} × ${item.qty}` : item.name
}

function itemHtml(item: JobFinishedItem): string {
  return `${esc(item.name)}${item.qty !== 1 ? ` <span style="color:#8a94a6">× ${esc(item.qty)}</span>` : ''}`
}

/**
 * Combined job-finished + review email. Item names and quantities only.
 * The review button is omitted when reviewUrl is blank. Never invents a URL.
 */
export function jobFinishedEmail(o: JobFinishedMailInput): { subject: string, text: string, html: string } {
  const first = customerFirstName(o.customerName)
  const greeting = first ? `Hi ${first},` : 'Hi there,'
  const work = String(o.description ?? '').trim()
  const items = o.items.filter((item) => item.name)
  const tech = oneLine(o.assigneeName)
  const address = oneLine(o.serviceAddress)
  const phone = oneLine(o.phone)
  const reviewUrl = oneLine(o.reviewUrl)
  const invoice = o.invoice

  const textParts = [
    greeting,
    '',
    `Thanks for choosing ${o.business}. Your visit is complete.`,
  ]
  if (work) textParts.push('', `Work: ${work}`)
  if (items.length) textParts.push('', ...items.map(itemLine))
  if (tech) textParts.push('', `Technician: ${tech}`)
  if (address) textParts.push(`Address: ${address}`)
  if (o.warrantyUrl) textParts.push('', `View your warranty: ${o.warrantyUrl}`)
  if (invoice) {
    textParts.push('', `Invoice INV-${invoice.number}`)
    textParts.push(...invoice.items.map(itemLine))
    textParts.push(`Total: ${usd(invoice.total)}`)
    if (invoice.paidTotal > 0 && !invoice.paid) {
      textParts.push(`Paid so far: ${usd(invoice.paidTotal)}`)
      textParts.push(`Balance due: ${usd(invoice.balance)}`)
    }
    if (invoice.deposit) textParts.push(`Deposit requested: ${usd(invoice.deposit.amount)}`)
    if (invoice.paid) textParts.push('Paid in full')
    textParts.push(invoice.canPay ? `Pay online: ${invoice.payUrl}` : `View invoice: ${invoice.payUrl}`)
  }
  if (phone) textParts.push('', `Questions? Call ${phone}.`)
  textParts.push('', 'Thanks,', o.business)
  if (reviewUrl) textParts.push('', `${REVIEW_BUTTON_LABEL}: ${reviewUrl}`)

  const rows = [
    ...(work ? [`<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">Work</td><td style="padding:8px 0;font-weight:700">${esc(work).replace(/\n/g, '<br>')}</td></tr>`] : []),
    ...(tech ? [`<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">Technician</td><td style="padding:8px 0;font-weight:700">${esc(tech)}</td></tr>`] : []),
    ...(address ? [`<tr><td style="padding:8px 12px 8px 0;color:#667085;white-space:nowrap;vertical-align:top">Address</td><td style="padding:8px 0;font-weight:700">${esc(address)}</td></tr>`] : []),
  ].join('')

  const itemRows = items.map((item) => `<tr><td colspan="2" style="padding:8px 0;border-top:1px solid #eef1f5">${itemHtml(item)}</td></tr>`).join('')
  const invoiceItems = invoice
    ? invoice.items.map((item) => `<tr><td colspan="2" style="padding:8px 0;border-top:1px solid #eef1f5">${itemHtml(item)}</td></tr>`).join('')
    : ''

  const htmlBody = `
      <p style="margin:0 0 12px">${esc(greeting)}</p>
      <p style="margin:0 0 12px">Thanks for choosing <strong>${esc(o.business)}</strong>. Your visit is complete.</p>
      ${rows ? `<table role="presentation" cellspacing="0" cellpadding="0" style="font-size:16px;margin:6px 0 16px">${rows}</table>` : ''}
      ${itemRows ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:15px;margin:8px 0">${itemRows}</table>` : ''}
      ${o.warrantyUrl ? button(o.warrantyUrl, WARRANTY_BUTTON_LABEL, '#1b3a5c') : ''}
      ${invoice ? `
      <p style="margin:16px 0 8px;font-weight:700">Invoice INV-${esc(invoice.number)}</p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:15px;margin:8px 0">${invoiceItems}
        <tr><td style="padding:10px 0;border-top:2px solid #1b3a5c;font-weight:800">Total${invoice.paid ? ' (paid)' : ''}</td><td style="padding:10px 0;border-top:2px solid #1b3a5c;text-align:right;font-weight:800">${esc(usd(invoice.total))}</td></tr>
        ${invoice.paidTotal > 0 && !invoice.paid ? `<tr><td style="padding:6px 0">Paid so far</td><td style="padding:6px 0;text-align:right">−${esc(usd(invoice.paidTotal))}</td></tr><tr><td style="padding:6px 0;font-weight:800">Balance due</td><td style="padding:6px 0;text-align:right;font-weight:800">${esc(usd(invoice.balance))}</td></tr>` : ''}
        ${invoice.deposit && !invoice.paid ? `<tr><td colspan="2" style="padding:6px 0;color:#475467">Deposit requested: ${esc(usd(invoice.deposit.amount))}${invoice.deposit.due > 0 ? ` (${esc(usd(invoice.deposit.due))} still to collect)` : ' (collected)'}</td></tr>` : ''}
      </table>
      ${invoice.canPay ? button(invoice.payUrl, payButtonLabel(invoice)) : button(invoice.payUrl, invoice.paid ? 'View receipt' : 'View invoice', '#1b3a5c')}
      ` : ''}
      ${phone ? `<p style="margin:0 0 12px;color:#475467">Questions? Call ${esc(phone)}.</p>` : ''}
      <p style="margin:0;color:#475467">Thanks,<br>${esc(o.business)}</p>
      ${reviewUrl ? button(reviewUrl, REVIEW_BUTTON_LABEL) : ''}`

  return {
    subject: `Your visit from ${o.business} is complete`.slice(0, 200),
    text: textParts.join('\n'),
    html: emailLayout({ business: o.business, phone: o.phone, website: o.website, body: htmlBody }),
  }
}

/** Counts only. Never include invoice totals, pay links, or customer addresses. */
export interface JobFinishedFlushResult {
  sent: number
  redirected: number
  skipped: number
  held: number
  failed: number
}

export function emptyFlushResult(): JobFinishedFlushResult {
  return { sent: 0, redirected: 0, skipped: 0, held: 0, failed: 0 }
}

async function warrantyUrlForJob(o: {
  orgId: string
  jobId: string
  customerId: string
  origin: string
  userId: string
}): Promise<string | undefined> {
  if (!isCustomerId(o.customerId)) return undefined
  const db = adminClient()
  const { data: warranty } = await db.from('warranties')
    .select('id, deleted')
    .eq('org_id', o.orgId)
    .eq('job_id', o.jobId)
    .eq('deleted', false)
    .limit(1)
    .maybeSingle()
  if (!warranty) return undefined

  const { data: customer } = await db.from('customers')
    .select('id, deleted')
    .eq('org_id', o.orgId)
    .eq('id', o.customerId)
    .maybeSingle()
  if (!customer || customer.deleted) return undefined

  const secret = portalSecret()
  const now = new Date()
  const { data: existing } = await db.from('customer_portal_links')
    .select('org_id, customer_id, token_hash, nonce, expires_at, revoked_at')
    .eq('org_id', o.orgId)
    .eq('customer_id', o.customerId)
    .maybeSingle()
  let row = existing as PortalLinkRow | null
  const active = !!row && portalAccessOk(tokenForRow(row, secret), row, secret, now)
  if (!active) {
    const minted = mintPortalLink(o.orgId, o.customerId, secret, now)
    const saved = {
      org_id: o.orgId,
      customer_id: o.customerId,
      token_hash: minted.tokenHash,
      nonce: minted.nonce,
      expires_at: minted.expiresAt,
      revoked_at: null as string | null,
      updated_at: now.toISOString(),
    }
    const write = row
      ? db.from('customer_portal_links').update(saved).eq('org_id', o.orgId).eq('customer_id', o.customerId)
      : db.from('customer_portal_links').insert({ ...saved, created_by: o.userId })
    const { error } = await write
    if (error) return undefined
    row = { ...saved, revoked_at: null }
  }
  const token = tokenForRow(row!, secret)
  return `${o.origin.replace(/\/+$/, '')}/c/${encodeURIComponent(token)}`
}

async function invoiceMailForJob(o: {
  orgId: string
  invoiceId: string
  origin: string
  userId: string
}): Promise<JobFinishedInvoiceMail | undefined> {
  const db = adminClient()
  const { data: inv } = await db.from('invoices')
    .select('id, number, data')
    .eq('org_id', o.orgId)
    .eq('id', o.invoiceId)
    .eq('deleted', false)
    .maybeSingle()
  if (!inv) return undefined
  const pub = publicInvoice(inv.number, inv.data)
  const { data: existing } = await db.from('invoice_links')
    .select('token, revoked')
    .eq('org_id', o.orgId)
    .eq('invoice_id', o.invoiceId)
    .maybeSingle()
  let token = existing && !existing.revoked ? existing.token as string : ''
  if (!token) {
    token = newToken()
    const { error } = await db.from('invoice_links').insert({
      token, org_id: o.orgId, invoice_id: o.invoiceId, created_by: o.userId,
    })
    if (error) {
      const { data: again } = await db.from('invoice_links').select('token, revoked').eq('org_id', o.orgId).eq('invoice_id', o.invoiceId).maybeSingle()
      if (!again || again.revoked) return undefined
      token = again.token as string
    }
  }
  const route = await orgPaymentRoute(o.orgId)
  return {
    number: pub.number,
    items: workItems(pub.items),
    total: pub.total,
    paidTotal: pub.paidTotal,
    balance: pub.balance,
    paid: pub.status === 'paid',
    deposit: pub.deposit,
    payUrl: `${o.origin.replace(/\/+$/, '')}/pay/${token}`,
    canPay: invoiceCanPay(pub, route.kind),
  }
}

async function markRow(
  orgId: string,
  jobId: string,
  scheduleKey: string,
  patch: { status: string, outcome?: string | null, sent_at?: string | null },
) {
  await adminClient().from('customer_notifications').update(patch).match({
    org_id: orgId, job_id: jobId, kind: JOB_FINISHED_KIND, schedule_key: scheduleKey,
  })
}

/**
 * Deliver one claimed job-finished row. Reads the saved job. Throws when
 * Resend fails so the caller can retry.
 */
export async function deliverJobFinished(o: {
  orgId: string
  jobId: string
  origin: string
  userId: string
  at?: Date
}): Promise<{ status: 'sent' | 'redirected' | 'skipped' | 'held', reason?: string }> {
  const db = adminClient()
  const org = await getOrg(o.orgId)
  const { data: row } = await db.from('jobs').select('data, deleted').eq('org_id', o.orgId).eq('id', o.jobId).maybeSingle()
  const job = (row?.data ?? null) as JobFinishedJob | null
  const decision = decideJobFinished({
    jobFound: !!row,
    jobDeleted: row?.deleted === true,
    job,
    settings: org.settings,
    qaSandbox: org.qaSandbox,
    at: o.at,
  })
  if (decision.action === 'hold') return { status: 'held', reason: decision.reason }
  if (decision.action === 'skip') return { status: 'skipped', reason: decision.reason }

  const settings = readNotificationSettings(org.settings)
  const warrantyUrl = job?.customerId
    ? await warrantyUrlForJob({ orgId: o.orgId, jobId: o.jobId, customerId: job.customerId, origin: o.origin, userId: o.userId })
    : undefined
  const invoice = job?.invoiceId
    ? await invoiceMailForJob({ orgId: o.orgId, invoiceId: job.invoiceId, origin: o.origin, userId: o.userId })
    : undefined
  const mail = jobFinishedEmail({
    business: org.business,
    phone: org.settings.phone,
    website: org.settings.website,
    customerName: job?.customer?.name ?? '',
    description: job?.description,
    items: workItems(job?.items),
    assigneeName: job ? formatJobAssignees(job, '') : '',
    serviceAddress: job?.serviceAddress,
    warrantyUrl,
    invoice,
    reviewUrl: settings.reviewUrl,
  })
  const to = String(job?.customer?.email ?? '').trim()
  const sent = await sendCustomerNotificationEmail({
    orgId: o.orgId,
    qaSandbox: org.qaSandbox,
    settings: org.settings,
    kind: JOB_FINISHED_KIND,
    at: o.at,
    to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    fromName: org.business,
    replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
  })
  if (sent.action === 'hold') return { status: 'held', reason: sent.reason }
  if (sent.action === 'skip') {
    return { status: 'skipped', reason: sent.reason === 'qa-sandbox' ? 'qa-sandbox' : 'type-off' }
  }
  if ('delivery' in sent && sent.delivery === 'redirected') return { status: 'redirected', reason: 'qa-redirected' }
  if ('delivery' in sent && sent.delivery === 'skipped') return { status: 'skipped', reason: 'qa-sandbox' }
  return { status: 'sent' }
}

/**
 * Claim and deliver pending job-finished rows for one company.
 * Quiet hours leave rows pending. The response is counts only.
 */
export async function flushJobFinishedNotifications(o: {
  orgId: string
  origin: string
  userId: string
  at?: Date
}): Promise<JobFinishedFlushResult> {
  const out = emptyFlushResult()
  const org = await getOrg(o.orgId)
  const gate = decideCustomerNotification({
    settings: org.settings,
    kind: JOB_FINISHED_KIND,
    at: o.at,
    qaSandbox: org.qaSandbox,
  })
  const db = adminClient()

  if (gate.action === 'hold') {
    const { count } = await db.from('customer_notifications')
      .select('job_id', { count: 'exact', head: true })
      .eq('org_id', o.orgId)
      .eq('kind', JOB_FINISHED_KIND)
      .eq('status', 'pending')
    out.held = count ?? 0
    if (out.held) {
      await db.from('customer_notifications')
        .update({ outcome: 'quiet-hours' })
        .eq('org_id', o.orgId)
        .eq('kind', JOB_FINISHED_KIND)
        .eq('status', 'pending')
    }
    return out
  }

  // Repeat kicks with nothing left to deliver must not claim, send, mint
  // invoice or portal links, or touch payments. Claim is still the lock
  // when a row is pending; this is the cheap no-op for an already-finished
  // job whose notification is sent, skipped, redirected, or failed.
  const { count: openCount, error: openError } = await db.from('customer_notifications')
    .select('job_id', { count: 'exact', head: true })
    .eq('org_id', o.orgId)
    .eq('kind', JOB_FINISHED_KIND)
    .in('status', ['pending', 'sending'])
  if (!openError && (openCount ?? 0) === 0) return out

  const { data: claimed, error } = await db.rpc('claim_job_finished_notifications', {
    p_org_id: o.orgId,
    p_limit: JOB_FINISHED_RUN_CAP,
  })
  if (error) throw Object.assign(new Error('Couldn’t check for finished-job emails'), { statusCode: 500 })
  const rows = (claimed ?? []) as Array<{ job_id: string, schedule_key: string, attempts: number }>

  for (const r of rows) {
    try {
      const res = await deliverJobFinished({
        orgId: o.orgId, jobId: r.job_id, origin: o.origin, userId: o.userId, at: o.at,
      })
      if (res.status === 'held') {
        // Quiet hours started after the pre-check, or the clock moved. Put the
        // row back without burning the attempt the claim just counted.
        await adminClient().from('customer_notifications').update({
          status: 'pending',
          attempts: Math.max(0, r.attempts - 1),
          outcome: 'quiet-hours',
          claimed_at: null,
        }).match({ org_id: o.orgId, job_id: r.job_id, kind: JOB_FINISHED_KIND, schedule_key: r.schedule_key })
        out.held++
        continue
      }
      await markRow(o.orgId, r.job_id, r.schedule_key, {
        status: res.status,
        outcome: res.reason ?? null,
        sent_at: res.status === 'sent' || res.status === 'redirected' ? new Date().toISOString() : null,
      })
      out[res.status]++
    } catch (e) {
      const reason = failureReason(e)
      // 429: leave pending, do not count the claim as a used attempt, stop the run.
      if (reason.startsWith('resend-429')) {
        await adminClient().from('customer_notifications').update({
          status: 'pending',
          attempts: Math.max(0, r.attempts - 1),
          outcome: reason,
          claimed_at: null,
        }).match({ org_id: o.orgId, job_id: r.job_id, kind: JOB_FINISHED_KIND, schedule_key: r.schedule_key })
        out.failed++
        break
      }
      await markRow(o.orgId, r.job_id, r.schedule_key, {
        status: r.attempts >= 3 ? 'failed' : 'pending',
        outcome: reason,
      })
      out.failed++
      console.error('[jobs] job-finished email failed', { orgId: o.orgId, jobId: r.job_id, attempt: r.attempts, reason })
    }
  }
  return out
}
