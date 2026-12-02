import type { H3Event } from 'h3'
import { expiresAt, isPast } from '../../app/utils/expiry'

export interface OrgSettings {
  businessName?: string
  phone?: string
  email?: string
  website?: string
  license?: string
  terms?: string
  preparedBy?: string
  validDays?: number
}

export async function getOrg(orgId: string) {
  const { data, error } = await adminClient().from('organizations').select('name, settings').eq('id', orgId).single()
  if (error || !data) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  const s = (data.settings ?? {}) as OrgSettings
  return { name: data.name as string, settings: s, business: s.businessName || (data.name as string) }
}

/** When a sent quote stops accepting approvals, based on its issue date. */
export function quoteLinkExpiresAt(link: { expires_at?: string | null, created_at?: string | null, snapshot?: unknown }) {
  if (link.expires_at) return link.expires_at
  const s = (link.snapshot ?? {}) as { d?: string, b?: { validDays?: number } }
  return expiresAt(s.d || link.created_at || new Date().toISOString(), s.b?.validDays ?? 30)
}
export const quoteLinkExpired = (link: { expires_at?: string | null, created_at?: string | null, snapshot?: unknown }) => isPast(quoteLinkExpiresAt(link))

export function appOrigin(event: H3Event) {
  return getRequestURL(event).origin
}

/**
 * Create or refresh the customer link for a quote. One link per quote; an
 * approved quote keeps showing exactly what was signed.
 */
export async function upsertLink(event: H3Event, orgId: string, quoteId: string, rawSnapshot: unknown, userId: string) {
  if (JSON.stringify(rawSnapshot ?? '').length > 300_000) throw createError({ statusCode: 413, statusMessage: 'Quote is too large to send' })
  const snapshot = stripPrivate(rawSnapshot)
  if (!isSnapshot(snapshot)) throw createError({ statusCode: 400, statusMessage: 'Bad quote' })
  const db = adminClient()

  const { data: quote } = await db.from('quotes').select('id, data').eq('org_id', orgId).eq('id', quoteId).eq('deleted', false).maybeSingle()
  if (!quote) throw createError({ statusCode: 409, statusMessage: 'This quote hasn’t finished saving yet. Try again in a moment.' })
  const { data: existing } = await db.from('quote_links').select('token').eq('org_id', orgId).eq('quote_id', quoteId).maybeSingle()
  if ((quote.data as { approval?: unknown }).approval && existing) {
    return { token: existing.token as string, url: `${appOrigin(event)}/s/${existing.token}`, quote }
  }

  const hash = sha256(stableStringify(snapshot))
  const token = (existing?.token as string | undefined) ?? newToken()
  const { error } = await db.from('quote_links').upsert({
    token, org_id: orgId, quote_id: quoteId, snapshot, snapshot_hash: hash,
    expires_at: expiresAt((snapshot as unknown as { d: string }).d, (snapshot as unknown as { b: { validDays?: number } }).b?.validDays ?? 30),
    created_by: userId, updated_at: new Date().toISOString(), revoked: false,
  }, { onConflict: 'token' })
  if (error) throw createError({ statusCode: 500, statusMessage: error.message })
  await db.from('quote_events').insert({ org_id: orgId, quote_id: quoteId, token, type: 'sent', detail: { by: userId, hash } })
  return { token, url: `${appOrigin(event)}/s/${token}`, quote }
}

/**
 * Tell the team (business email + whoever sent the quote) that something
 * happened. Never throws: a failed notification must not break the
 * customer's approval.
 */
export async function notifyTeam(orgId: string, quoteId: string, subject: string, bodyHtml: string, bodyText: string, extraUserId?: string | null) {
  try {
    const db = adminClient()
    const org = await getOrg(orgId)
    const to = new Set<string>()
    if (isEmail(org.settings.email)) to.add(org.settings.email.toLowerCase())
    if (extraUserId) {
      const { data } = await db.from('members').select('email, active').eq('org_id', orgId).eq('user_id', extraUserId).maybeSingle()
      if (data?.active && isEmail(data.email)) to.add(data.email.toLowerCase())
    }
    if (!to.size) return
    await sendEmail({
      to: [...to], subject, fromName: org.business, text: bodyText,
      html: emailLayout({ business: org.business, phone: org.settings.phone, website: org.settings.website, body: bodyHtml }),
    })
    await db.from('quote_events').insert({ org_id: orgId, quote_id: quoteId, type: 'notified', detail: { to: [...to], subject } })
  } catch (e) {
    console.error('[notify] failed:', (e as Error).message)
  }
}
