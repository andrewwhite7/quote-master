// Make the signed agreement PDF for an approved quote, store it, and email it
// to the customer and the business (once; resend: true to send again).
// Called after an in-person approval syncs. Link approvals do this themselves.
//
// Body: { orgId, quoteId, resend? }  →  { emailed, alreadySent }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, quoteId?: string, resend?: boolean }>(event)
  const { orgId, quoteId } = body ?? {}
  if (!isUuid(orgId) || typeof quoteId !== 'string' || !quoteId) throw createError({ statusCode: 400, statusMessage: 'Missing quote' })
  await caller(event, orgId)
  const r = await deliverAgreement(orgId, quoteId, { resend: body?.resend === true })
  return { emailed: r.emailed, alreadySent: r.alreadySent }
})
