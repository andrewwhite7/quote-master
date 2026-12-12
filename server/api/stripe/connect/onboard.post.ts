// Owner/admin: start (or continue) connecting this company's own Stripe
// account (Express). Returns only { url } for Stripe's hosted onboarding.
// The account id is saved server-side and never sent to the browser.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event).catch(() => null)
  const { orgId } = await requireStripeManager(event, body?.orgId)
  const s = stripe()
  const db = adminClient()
  const mode = keyLivemode(stripeKey())

  let org = await loadOrgStripe(orgId)
  if (!org) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  if (org.stripe_account_id && org.stripe_livemode !== mode) {
    throw createError({ statusCode: 409, statusMessage: 'This company’s Stripe account was connected in a different mode. Please contact support.' })
  }
  if (!org.stripe_account_id) {
    const created = await s.accounts.create({
      type: 'express',
      country: 'US',
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { orgId },
    }, { idempotencyKey: `connect-account:${orgId}` })
    // Atomic: only the first save wins, so two clicks can't leave two accounts.
    const { error } = await db.from('organizations')
      .update({ stripe_account_id: created.id, stripe_livemode: mode, stripe_connected_at: new Date().toISOString() })
      .eq('id', orgId).is('stripe_account_id', null)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not save the Stripe connection. Please try again.' })
    org = await loadOrgStripe(orgId)
  }
  const account = org?.stripe_account_id
  if (!account) throw createError({ statusCode: 500, statusMessage: 'Could not start Stripe setup. Please try again.' })

  const origin = appOrigin(event)
  const link = await s.accountLinks.create({
    account,
    type: 'account_onboarding',
    return_url: `${origin}/settings?stripe=return`,
    refresh_url: `${origin}/settings?stripe=refresh`,
  })
  return { url: link.url }
})
