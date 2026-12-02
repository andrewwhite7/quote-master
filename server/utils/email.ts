import process from 'node:process'

// Sends email through Resend (the same account as sign-in codes), from the
// verified truesafegaragedoors.com domain. RESEND_API_KEY is set in Vercel.
const FROM_ADDRESS = 'quotes@truesafegaragedoors.com'

export interface EmailAttachment { filename: string, content: Buffer | Uint8Array }

export async function sendEmail(opts: {
  to: string | string[]
  subject: string
  html: string
  text: string
  fromName: string
  replyTo?: string
  attachments?: EmailAttachment[]
}) {
  // Tests: write the email to a folder instead of sending it. Never set in Vercel.
  if (process.env.EMAIL_OUTBOX_DIR) {
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(process.env.EMAIL_OUTBOX_DIR, { recursive: true })
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    writeFileSync(`${process.env.EMAIL_OUTBOX_DIR}/${id}.json`, JSON.stringify({
      ...opts, to: Array.isArray(opts.to) ? opts.to : [opts.to],
      attachments: opts.attachments?.map((a) => ({ filename: a.filename, bytes: a.content.length, pdfHeader: Buffer.from(a.content).subarray(0, 5).toString() })),
    }))
    return { id }
  }
  // Dev and Preview: every email goes to one test inbox instead of the real
  // recipients (who are named in the subject). Never set in Production.
  const redirect = process.env.EMAIL_REDIRECT_TO?.trim()
  if (redirect) {
    const real = (Array.isArray(opts.to) ? opts.to : [opts.to]).join(', ')
    opts = { ...opts, to: [redirect], subject: `[TEST to ${real}] ${opts.subject}`.slice(0, 250) }
  }
  const key = process.env.RESEND_API_KEY
  if (!key) throw createError({ statusCode: 500, statusMessage: 'Email isn’t set up on the server yet' })
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      // Quotes in a display name break some mail apps; strip them.
      from: `${opts.fromName.replace(/["<>]/g, '')} <${FROM_ADDRESS}>`,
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
    throw createError({ statusCode: 502, statusMessage: 'The email couldn’t be sent. Try again in a minute.' })
  }
  return (await res.json()) as { id: string }
}

export const isEmail = (s: unknown): s is string => typeof s === 'string' && s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)

/** Escape text for HTML email bodies. */
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]!))

export const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(n)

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
