// Stripe Terminal connection token for the signed-in shop. Created on the
// connected account (direct charges). Never returned without a session.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const body = await readBody(event)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await caller(event, orgId)
  if ((await orgPaymentRoute(orgId)).kind === 'none') throw createError({ statusCode: 409, statusMessage: 'Connect Stripe in Settings to take cards here.' })
  const { locationId } = await ensureTerminalLocation(orgId)
  const { client, stripeAccount } = await stripeForOrg(orgId)
  const token = await client.terminal.connectionTokens.create({ location: locationId }, acct({ stripeAccount }))
  if (!token.secret) throw createError({ statusCode: 502, statusMessage: 'Could not start Tap to Pay. Try again.' })
  return { secret: token.secret, locationId, stripeAccount: stripeAccount ?? null, testMode: stripeTestMode() }
})
