// Team: get the customer's pay link for an invoice (made once, then reused).
// Body: { orgId, invoiceId }  →  { url }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, invoiceId?: string }>(event)
  const { orgId, invoiceId } = body ?? {}
  if (!isUuid(orgId) || typeof invoiceId !== 'string' || !invoiceId || invoiceId.length > 64) throw createError({ statusCode: 400, statusMessage: 'Missing invoice' })
  const { user } = await caller(event, orgId)
  const { url } = await upsertPayLink(event, orgId, invoiceId, user.id)
  return { url }
})
