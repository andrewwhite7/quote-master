import { tuneUpEmailDraft } from '../../../app/utils/tuneUp'
import { requireOffice } from '../../utils/team'
import { loadTuneUpList } from '../../utils/tuneUp'

// Tune-up reminder. Nothing sends until the owner taps Send.
// Body: { rowId, orgId? }  →  { ok, to }
// The recipient is the email on this company's due-list row, never a client-supplied address.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const office = await requireOffice(event, 'Only owners and admins can send a tune-up reminder')
  const body = await readBody<{ rowId?: string, orgId?: string }>(event)
  if (typeof body?.orgId === 'string' && body.orgId && body.orgId !== office.orgId) {
    throw createError({ statusCode: 403, statusMessage: 'That company is not yours' })
  }
  const rowId = typeof body?.rowId === 'string' ? body.rowId.trim() : ''
  if (!rowId) throw createError({ statusCode: 400, statusMessage: 'Missing customer' })

  const list = await loadTuneUpList(office.orgId)
  const row = list.rows.find((item) => item.id === rowId)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'That customer is not on this tune-up list' })
  const to = row.email.trim()
  if (!isEmail(to)) throw createError({ statusCode: 400, statusMessage: 'Add the customer’s email first' })

  const org = await getOrg(office.orgId)
  const draft = tuneUpEmailDraft(row, { business: org.business, phone: org.settings.phone, trade: org.trade })
  const mailed = await sendEmail({
    orgId: office.orgId,
    qaSandbox: org.qaSandbox,
    to,
    fromName: org.business,
    replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
    subject: draft.subject,
    text: draft.text,
    html: emailLayout({
      business: org.business,
      phone: org.settings.phone,
      website: org.settings.website,
      body: `
        <p style="margin:0 0 12px">Hi ${esc((row.name || '').trim().split(/\s+/)[0] || 'there')},</p>
        <p style="margin:0 0 12px">${org.trade === 'other' ? "It's time for a visit." : "It's time for a tune-up and safety check."}${row.lastJobDate ? ` Our last visit was <strong>${esc(row.lastJobDate)}</strong>${row.workDone ? ` (${esc(row.workDone)})` : ''}.` : ''}${row.reasons.includes('warranty') && row.warrantyEndsOn ? ` Your warranty coverage ends ${esc(row.warrantyEndsOn)}.` : ''}</p>
        <p style="margin:0 0 12px">${org.settings.phone ? `Call ${esc(org.settings.phone)} to book a ${org.trade === 'other' ? 'visit' : 'tune-up'}.` : `Reply to this email or call the office to book a ${org.trade === 'other' ? 'visit' : 'tune-up'}.`}</p>
        <p style="margin:0;color:#475467">Thanks,<br>${esc(org.business)}${org.settings.phone ? `<br>${esc(org.settings.phone)}` : ''}</p>`,
    }),
  })
  return { ok: true, to, delivery: mailed.delivery }
})
