// Ensure a Terminal Location exists for this company and return its id.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await caller(event, orgId)
  if ((await orgPaymentRoute(orgId)).kind === 'none') throw createError({ statusCode: 409, statusMessage: 'Connect Stripe in Settings to take cards here.' })
  const loc = await ensureTerminalLocation(orgId)
  return { locationId: loc.locationId, stripeAccount: loc.stripeAccount ?? null, displayName: loc.displayName, testMode: stripeTestMode() }
})
