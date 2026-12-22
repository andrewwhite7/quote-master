import process from 'node:process'
import { createError } from 'h3'

// Sends email through Resend (the same account as sign-in codes). Every sender
// is on squatchflow.com, which must be a verified sending domain in Resend.
// RESEND_API_KEY is set in Vercel. No tenant sends from another company's domain.
const DEFAULT_FROM_ADDRESS = 'no-reply@squatchflow.com'

function cleanAddress(value: string | undefined): string {
  return value?.trim().replace(/[\s"<>]/g, '') ?? ''
}

/** Sender address for all company email. Set EMAIL_FROM_ADDRESS to override the squatchflow.com default. */
export function emailFromAddress(): string {
  return cleanAddress(process.env.EMAIL_FROM_ADDRESS) || DEFAULT_FROM_ADDRESS
}

/** Company email sender: the company name as display name on the shared platform address. */
export function companyFrom(fromName: string): string {
  // Quotes in a display name break some mail apps; strip them.
  const name = fromName.replace(/["<>\r\n]/g, '').trim() || 'SquatchFlow'
  return `${name} <${emailFromAddress()}>`
}

/** Welcome sender. Set WELCOME_EMAIL_FROM to override; otherwise the shared squatchflow.com sender is used. */
export function welcomeFrom(): string {
  const address = cleanAddress(process.env.WELCOME_EMAIL_FROM) || emailFromAddress()
  return `SquatchFlow <${address}>`
}

/** Owner alert sender. OWNER_ALERT_FROM is used as written when set; otherwise the shared squatchflow.com sender. */
export function ownerAlertFrom(): string {
  return process.env.OWNER_ALERT_FROM?.trim() || `SquatchFlow <${emailFromAddress()}>`
}

export interface EmailAttachment { filename: string, content: Buffer | Uint8Array }

export type OutboundPlan =
  | { action: 'send', to: string | string[], subject: string }
  | { action: 'redirect', to: string[], subject: string }
  | { action: 'skip' }

/**
 * A QA sandbox company never emails the original recipient. EMAIL_REDIRECT_TO
 * receives it when that variable is set; otherwise the send is skipped.
 * Other companies keep the existing redirect-or-send behavior.
 */
export function planOutboundEmail(opts: {
  to: string | string[]
  subject: string
  qaSandbox: boolean
  redirectTo?: string
}): OutboundPlan {
  const redirect = opts.redirectTo?.trim() ?? ''
  if (opts.qaSandbox && !redirect) return { action: 'skip' }
  if (!redirect) return { action: 'send', to: opts.to, subject: opts.subject }
  const real = (Array.isArray(opts.to) ? opts.to : [opts.to]).join(', ')
  return {
    action: 'redirect',
    to: [redirect],
    subject: `[TEST to ${real}] ${opts.subject}`.slice(0, 250),
  }
}

export type EmailDelivery = 'sent' | 'skipped' | 'redirected'

/** History label. A QA skip or redirect is not recorded as emailed or notified. */
export function emailLogType(delivery: EmailDelivery, whenSent: 'emailed' | 'notified'): 'emailed' | 'notified' | 'skipped' | 'redirected' {
  return delivery === 'sent' ? whenSent : delivery
}

/** Put an address on the list that matches what actually happened. */
export function noteQaDelivery(delivery: EmailDelivery, address: string, lists: { emailed: string[], skipped: string[], redirected: string[] }) {
  if (delivery === 'skipped') lists.skipped.push(address)
  else if (delivery === 'redirected') lists.redirected.push(address)
  else lists.emailed.push(address)
}

export async function sendEmail(opts: {
  to: string | string[]
  subject: string
  html?: string
  /** Send as SquatchFlow (`welcomeFrom()`), not as the company. */
  platformFrom?: boolean
  /** Optional Resend idempotency key. Only the one-time owner welcome should set this. */
  idempotencyKey?: string
  text: string
  fromName: string
  replyTo?: string
  attachments?: EmailAttachment[]
  /** Company this message is for. Required so a caller cannot skip the QA check. */
  orgId: string
  /** From getOrg().qaSandbox. The server already loaded it; this does not read the database again. */
  qaSandbox: boolean
}): Promise<{ id: string, delivery: EmailDelivery }> {
  // Tests: write the email to a folder instead of sending it. Never set in Vercel.
  if (process.env.EMAIL_OUTBOX_DIR) {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(process.env.EMAIL_OUTBOX_DIR, { recursive: true })
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    writeFileSync(`${process.env.EMAIL_OUTBOX_DIR}/${id}.json`, JSON.stringify({
      ...opts, to: Array.isArray(opts.to) ? opts.to : [opts.to],
      attachments: opts.attachments?.map((a) => ({ filename: a.filename, bytes: a.content.length, pdfHeader: Buffer.from(a.content).subarray(0, 5).toString() })),
    }))
    return { id, delivery: 'sent' }
  }
  // Dev and Preview: every email goes to one test inbox instead of the real
  // recipients (who are named in the subject). Never set in Production.
  // A QA sandbox company never emails the customer, including in Production.
  // qaSandbox comes from getOrg, so a real company does not take a second read.
  const plan = planOutboundEmail({
    to: opts.to,
    subject: opts.subject,
    qaSandbox: opts.qaSandbox,
    redirectTo: process.env.EMAIL_REDIRECT_TO,
  })
  if (plan.action === 'skip') {
    const to = Array.isArray(opts.to) ? opts.to : [opts.to]
    console.warn('[email] skipped send for QA sandbox company', { orgId: opts.orgId, to })
    return { id: 'qa-sandbox-skipped', delivery: 'skipped' }
  }
  if (plan.action === 'redirect') opts = { ...opts, to: plan.to, subject: plan.subject }
  const key = process.env.RESEND_API_KEY
  if (!key) throw createError({ statusCode: 500, statusMessage: 'Email isn’t set up on the server yet' })
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json',
      ...(opts.idempotencyKey ? { 'Idempotency-Key': opts.idempotencyKey } : {}),
    },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      from: opts.platformFrom ? welcomeFrom() : companyFrom(opts.fromName),
      to: Array.isArray(opts.to) ? opts.to : [opts.to],
      subject: opts.subject,
      html: opts.html,
      text: opts.text,
      ...(opts.replyTo ? { reply_to: opts.replyTo } : {}),
      ...(opts.attachments?.length ? { attachments: opts.attachments.map((a) => ({ filename: a.filename, content: Buffer.from(a.content).toString('base64') })) } : {}),
    }),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    console.error('[email] Resend refused:', res.status, detail.slice(0, 300))
    // Resend's error name (e.g. validation_error) is a fixed label, safe to keep.
    const resendName = (/"name"\s*:\s*"([a-z_]{1,40})"/.exec(detail)?.[1]) ?? ''
    throw createError({ statusCode: 502, statusMessage: 'The email couldn’t be sent. Try again in a minute.', data: { resendStatus: res.status, resendName } })
  }
  const body = (await res.json()) as { id: string }
  if (plan.action === 'redirect' && opts.qaSandbox) {
    console.info('[email] redirected send for QA sandbox company', { orgId: opts.orgId })
    return { id: body.id, delivery: 'redirected' }
  }
  return { id: body.id, delivery: 'sent' }
}

export const isEmail = (s: unknown): s is string => typeof s === 'string' && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

/** Escape text for HTML email bodies. */
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]!))

const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0 })
const usdCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 })
/** Same rule as the pay page: whole dollars stay "$1,149"; any cents use two digits, so $143.50 is never "$143.5". */
export const usd = (n: number) => {
  const cents = Math.round((Number(n) || 0) * 100)
  return (Math.abs(cents) % 100 === 0 ? usdWhole : usdCents).format(cents / 100)
}

/** Branded wrapper for every email: navy header, white card, footer with phone. */
export function emailLayout(o: { business: string, phone?: string, website?: string, body: string }) {
  return `<!doctype html><html><body style="margin:0;background:#f5f7fa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f5f7fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px">
<tr><td style="background:#1b3a5c;border-radius:16px 16px 0 0;padding:22px 26px;color:#fff;font-size:17px;font-weight:700">${esc(o.business)}</td></tr>
<tr><td style="background:#fff;border-radius:0 0 16px 16px;padding:26px;font-size:16px;line-height:1.55">${o.body}</td></tr>
<tr><td style="padding:18px 8px;text-align:center;color:#8a94a6;font-size:13px">${esc(o.business)}${o.phone ? ` · ${esc(o.phone)}` : ''}${o.website ? ` · ${esc(o.website)}` : ''}</td></tr>
</table></td></tr></table></body></html>`
}

export function button(href: string, label: string, color = '#0f9d6b') {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0"><tr><td style="background:${color};border-radius:12px">
<a href="${esc(href)}" style="display:inline-block;padding:15px 26px;color:#fff;font-weight:700;font-size:17px;text-decoration:none">${esc(label)}</a></td></tr></table>`
}
