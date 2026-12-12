// Owner/admin: a one-time login link to this company's Stripe Express dashboard.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event).catch(() => null)
  const { orgId } = await requireStripeManager(event, body?.orgId)
  const org = await loadOrgStripe(orgId)
  if (!org?.stripe_account_id || !org.stripe_details_submitted) {
    throw createError({ statusCode: 409, statusMessage: 'Finish connecting Stripe first.' })
  }
  const link = await stripe().accounts.createLoginLink(org.stripe_account_id)
  return { url: link.url }
})
