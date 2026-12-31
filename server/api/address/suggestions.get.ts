// Signed-in address suggestions. Returns { available: false } until a
// Google Maps key is set, so the app simply stays a normal text input.
export default defineEventHandler(async (event) => {
  const { orgId, q, sessionToken } = getQuery(event) as { orgId?: string, q?: string, sessionToken?: string }
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await caller(event, orgId)
  setHeader(event, 'Cache-Control', 'no-store')
  if (!placesEnabled()) return { available: false, suggestions: [] }
  const input = String(q ?? '').trim().slice(0, 120)
  if (input.length < 3) return { available: true, suggestions: [] }
  if (typeof sessionToken !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(sessionToken)) {
    throw createError({ statusCode: 400, statusMessage: 'Bad session' })
  }
  const result = await suggestAddresses(input, sessionToken, orgId)
  if (result.unavailable) return { available: true, suggestions: [], unavailable: true }
  return { available: true, suggestions: result.suggestions }
})
