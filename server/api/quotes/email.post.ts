// Email a quote to the customer from quotes@truesafegaragedoors.com, with a
// button to their link. Replies go to the business email.
//
// Body: { orgId, quoteId, snapshot, to }  →  { ok, url }
// `to` is one address (as before) or a list; `recipients` is accepted as an alias.
// Everyone gets the same email and link.
import { parseRecipients } from '#shared/utils/recipients'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, quoteId?: string, snapshot?: unknown, to?: string | string[], recipients?: string[] }>(event)
  const { orgId, quoteId } = body ?? {}
  const parsed = parseRecipients(body?.recipients ?? body?.to)
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId) throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.error })
  const recipients = parsed.to

  const { user } = await caller(event, orgId)
  const { token, url } = await upsertLink(event, orgId, quoteId, body.snapshot, user.id)
  const org = await getOrg(orgId)
  const snap = stripPrivate(body.snapshot) as Snapshot & { t?: string, note?: string, c?: { name?: string }, b?: { preparedBy?: string } }
  const fullName = (snap.c?.name || '').trim()
  const { data: me } = await adminClient().from('members').select('display_name').eq('org_id', orgId).eq('user_id', user.id).maybeSingle()
  const from = me?.display_name || snap.b?.preparedBy || org.business
  const prices = snap.o.map((o) => optionPrice(o))
  const lo = Math.min(...prices), hi = Math.max(...prices)
  const range = snap.o.length > 1 ? `${snap.o.length} options from ${usd(lo)} to ${usd(hi)}` : usd(lo)

  // Same order as the customer's page (Settings > "Show options": high to low by default).
  const order = (snap as { b?: { presentOrder?: string } }).b?.presentOrder ?? 'high-low'
  const shown = [...snap.o]
  if (order === 'high-low') shown.sort((x, y) => optionPrice(y) - optionPrice(x))
  if (order === 'low-high') shown.sort((x, y) => optionPrice(x) - optionPrice(y))
  const optionRows = shown.map((o) => `<tr><td style="padding:8px 0;border-top:1px solid #eef1f5">${esc(o.tier ? `${o.tier} · ` : '')}<strong>${esc(o.name)}</strong></td><td style="padding:8px 0;border-top:1px solid #eef1f5;text-align:right;font-weight:700">${esc(usd(optionPrice(o)))}</td></tr>`).join('')
  for (const to of recipients) {
    const mailed = await sendEmail({
      orgId, qaSandbox: org.qaSandbox, to, fromName: org.business, replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
      subject: `Your quote from ${org.business}${snap.t ? ` - ${snap.t}` : ''}`,
      text: `Hi ${fullName || 'there'},\n\nHere's your quote from ${org.business}: ${range}.\n\nSee your options and approve: ${url}\n\nThanks,\n${from}\n${org.settings.phone ?? ''}`,
      html: emailLayout({ business: org.business, phone: org.settings.phone, website: org.settings.website, body: `
        <p style="margin:0 0 12px">Hi ${esc(fullName || 'there')},</p>
        <p style="margin:0 0 12px">Here's your quote${snap.t ? ` for <strong>${esc(snap.t)}</strong>` : ''}. Pick the option that's right for you and approve it right from your phone.</p>
        ${snap.note ? `<p style="margin:0 0 12px;padding:12px 14px;background:#f5f7fa;border-radius:10px;color:#475467;white-space:pre-line">${esc(snap.note)}</p>` : ''}
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:15px;margin:8px 0">${optionRows}</table>
        ${button(url, 'See your options')}
        <p style="margin:0;color:#475467">Thanks,<br>${esc(from)}<br>${esc(org.settings.phone ?? '')}</p>` }),
    })

    await adminClient().from('quote_events').insert({
      org_id: orgId, quote_id: quoteId, token, type: emailLogType(mailed.delivery, 'emailed'),
      detail: { to, by: user.id, delivery: mailed.delivery },
    })
  }

  return { ok: true, url, sent: recipients }
})
