// Plan price and trial length for Settings and the paywall. The price is
// read from Stripe. Nothing here is a hard-coded amount.
export default defineEventHandler(async (event) => {
  const orgId = getQuery(event).orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  return companyPlanSummary(event, orgId)
})
