// Stripe Customer Portal, where an owner or admin can cancel. Cancellation
// takes effect at the end of the period (including a free trial). No fee.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event)
  if (!isUuid(body?.orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const url = await startBillingPortal(event, body.orgId)
  return { url }
})
