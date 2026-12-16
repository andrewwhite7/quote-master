// Copy, email, revoke, or replace the one portal link for a customer.
//
// Body: { orgId, customerId, action: 'link' | 'send' | 'revoke' | 'regenerate' }
// link/send → { url, expiresAt, sent? }
// revoke → { revoked: true }
//
// Any active member who can already open this customer (the company read
// policy is every member) may copy or email the link. Only an owner or
// admin may turn it off or replace it. The raw token is returned once
// here and stored only as a hash.
import { isEmail, sendEmail, emailLayout, button, esc } from '../../utils/email'
import { appOrigin } from '../../utils/quotes'
import { caller, isUuid, adminClient } from '../../utils/team'
import {
  isCustomerId, mintPortalLink, portalAccessOk, portalSecret, tokenForRow,
  type PortalLinkRow,
} from '../../utils/customerPortal'

type Action = 'link' | 'send' | 'revoke' | 'regenerate'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, customerId?: string, action?: string }>(event)
  const orgId = body?.orgId
  const customerId = body?.customerId
  const action = body?.action as Action
  if (!isUuid(orgId) || !isCustomerId(customerId)) throw createError({ statusCode: 400, statusMessage: 'Missing customer' })
  if (action !== 'link' && action !== 'send' && action !== 'revoke' && action !== 'regenerate') {
    throw createError({ statusCode: 400, statusMessage: 'Missing customer' })
  }
  const { user, role } = await caller(event, orgId)
  const manager = role === 'owner' || role === 'admin'
  if ((action === 'revoke' || action === 'regenerate') && !manager) {
    throw createError({ statusCode: 403, statusMessage: 'Only an owner or admin can change this link' })
  }

  const db = adminClient()
  const { data: customer, error: customerError } = await db.from('customers')
    .select('id, data, deleted')
    .eq('org_id', orgId)
    .eq('id', customerId)
    .maybeSingle()
  if (customerError) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  if (!customer || customer.deleted) {
    throw createError({ statusCode: 409, statusMessage: customer?.deleted ? 'That customer was deleted.' : 'This customer hasn’t finished saving yet. Try again in a moment.' })
  }

  const { data: existing, error: existingError } = await db.from('customer_portal_links')
    .select('org_id, customer_id, token_hash, nonce, expires_at, revoked_at')
    .eq('org_id', orgId)
    .eq('customer_id', customerId)
    .maybeSingle()
  if (existingError) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })

  if (action === 'revoke') {
    if (existing) {
      const { error } = await db.from('customer_portal_links')
        .update({ revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('org_id', orgId)
        .eq('customer_id', customerId)
      if (error) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
    }
    return { revoked: true }
  }

  const secret = portalSecret()
  const now = new Date()
  let row = existing as PortalLinkRow | null
  const active = !!row && portalAccessOk(tokenForRow(row, secret), row, secret, now)
  if (action === 'regenerate' || !active) {
    if (!manager && row && !active) {
      throw createError({ statusCode: 403, statusMessage: 'Ask an owner to turn this link back on.' })
    }
    const minted = mintPortalLink(orgId, customerId, secret, now)
    const saved = {
      org_id: orgId,
      customer_id: customerId,
      token_hash: minted.tokenHash,
      nonce: minted.nonce,
      expires_at: minted.expiresAt,
      revoked_at: null as string | null,
      updated_at: now.toISOString(),
    }
    const write = row
      ? db.from('customer_portal_links').update(saved).eq('org_id', orgId).eq('customer_id', customerId)
      : db.from('customer_portal_links').insert({ ...saved, created_by: user.id })
    const { error } = await write
    if (error) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
    row = { ...saved, revoked_at: null }
  }

  const token = tokenForRow(row!, secret)
  const url = `${appOrigin(event)}/c/${encodeURIComponent(token)}`
  const expiresAt = row!.expires_at
  if (action !== 'send') return { url, expiresAt, revoked: false }

  const customerData = (customer.data ?? {}) as { email?: unknown, name?: unknown }
  const email = typeof customerData.email === 'string' ? customerData.email.trim() : ''
  if (!isEmail(email)) return { url, expiresAt, sent: false }
  const { data: org, error: orgError } = await db.from('organizations')
    .select('name, settings, qa_sandbox')
    .eq('id', orgId)
    .maybeSingle()
  if (orgError || !org) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  const settings = (org.settings ?? {}) as { businessName?: string, phone?: string, email?: string, website?: string }
  const business = settings.businessName || (org.name as string) || 'Your company'
  const who = typeof customerData.name === 'string' && customerData.name.trim() ? customerData.name.trim() : 'there'
  let sent = false
  try {
    const mailed = await sendEmail({
      orgId,
      qaSandbox: org.qa_sandbox === true,
      to: email,
      fromName: business,
      replyTo: isEmail(settings.email) ? settings.email : undefined,
      subject: `Your quotes and invoices from ${business}`,
      text: `Hi ${who},\n\nHere is a private link to your quotes, invoices, and warranties from ${business}. It works for 90 days.\n\n${url}\n\nThanks,\n${business}${settings.phone ? `\n${settings.phone}` : ''}`,
      html: emailLayout({
        business, phone: settings.phone, website: settings.website,
        body: `<p style="margin:0 0 12px">Hi ${esc(who)},</p>
          <p style="margin:0 0 12px">Here is a private link to your quotes, invoices, and warranties. It works for 90 days.</p>
          ${button(url, 'View your paperwork')}
          <p style="margin:0;color:#475467">Thanks,<br>${esc(business)}<br>${esc(settings.phone ?? '')}</p>`,
      }),
    })
    sent = mailed.delivery === 'sent' || mailed.delivery === 'redirected'
  } catch (err) {
    console.error('[portal] email failed', (err as { statusCode?: number }).statusCode ?? 'error')
    sent = false
  }
  return { url, expiresAt, sent, ...(sent ? { to: email } : {}) }
})
