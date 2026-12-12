// Owner/admin: this company's Stripe connection, synced from Stripe.
// Only booleans go to the browser, never the account id.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { orgId } = await requireStripeManager(event, getQuery(event).orgId)
  let org = await loadOrgStripe(orgId)
  if (!org) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  if (org.stripe_account_id) {
    let account
    try {
      account = await stripe().accounts.retrieve(org.stripe_account_id)
    } catch {
      throw createError({ statusCode: 502, statusMessage: 'Couldn’t reach Stripe. Please try again.' })
    }
    const flags = flagsFromAccount(account, keyLivemode(stripeKey()))
    const { error } = await adminClient().from('organizations').update(flags).eq('id', orgId)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Couldn’t save the Stripe status. Please try again.' })
    org = { ...org, ...flags, stripe_livemode: flags.stripe_livemode ?? org.stripe_livemode }
  }
  return {
    state: connectState(org),
    chargesEnabled: org.stripe_charges_enabled === true,
    payoutsEnabled: org.stripe_payouts_enabled === true,
    detailsSubmitted: org.stripe_details_submitted === true,
    // True only for the one company still on the SquatchFlow account.
    usingPlatformAccount: org.stripe_use_platform_account === true,
  }
})
