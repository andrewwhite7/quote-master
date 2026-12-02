// Formatted address for a chosen suggestion.
export default defineEventHandler(async (event) => {
  const { orgId, placeId, sessionToken } = getQuery(event) as { orgId?: string, placeId?: string, sessionToken?: string }
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await caller(event, orgId)
  setHeader(event, 'Cache-Control', 'no-store')
  if (!placesEnabled()) return { available: false, address: '' }
  if (typeof placeId !== 'string' || placeId.length < 5 || placeId.length > 300 || typeof sessionToken !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(sessionToken)) {
    throw createError({ statusCode: 400, statusMessage: 'Bad address request' })
  }
  return { available: true, address: await placeAddress(placeId, sessionToken) }
})
