// Start Stripe Checkout for the company subscription. Owner or admin only.
// The webhook, not this route, is what marks the company as subscribed.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event)
  if (!isUuid(body?.orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const url = await startCompanyCheckout(event, body.orgId)
  return { url }
})
