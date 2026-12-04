// Team: get the customer's pay link for an invoice (made once, then reused).
// Body: { orgId, invoiceId }  →  { url }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, invoiceId?: string }>(event)
  const { orgId, invoiceId } = body ?? {}
  if (!isUuid(orgId) || typeof invoiceId !== 'string' || !invoiceId || invoiceId.length > 64) throw createError({ statusCode: 400, statusMessage: 'Missing invoice' })
  const { user, role } = await caller(event, orgId)
  if (role === 'tech') throw createError({ statusCode: 403, statusMessage: 'Only owners and admins can access invoices and payment links' })
  const { url } = await upsertPayLink(event, orgId, invoiceId, user.id)
  return { url }
})
