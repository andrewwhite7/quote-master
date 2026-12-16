// Owner/admin: the company's Stripe connection, synced from Stripe.
// GET ?orgId=  →  { state, chargesEnabled, payoutsEnabled, detailsSubmitted, usingPlatformAccount }
// Booleans only. Never returns the account id.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const orgId = getQuery(event).orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireOwnerOrAdmin(event, orgId)
  const db = adminClient()
  const read = async () => (await db.from('organizations').select(ORG_STRIPE_COLUMNS).eq('id', orgId).maybeSingle()).data as OrgStripeRow | null
  let row = await read()
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  if (row.stripe_account_id && stripeEnabled()) {
    try {
      // Accounts v2 is what Connect onboarding creates. A v1 id (older rows,
      // the e2e stand-in) still reads through the v1 Accounts API.
      const id = row.stripe_account_id
      const s = stripe()
      let account
      try {
        account = await s.v2.core.accounts.retrieve(id, { include: ['configuration.merchant', 'requirements'] })
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode !== 404) throw e
        account = await s.accounts.retrieve(id)
      }
      const cols = accountColumns(account)
      await db.from('organizations').update(cols).eq('id', orgId)
      row = { ...row, ...cols }
    } catch (e) {
      // Stripe unreachable: show what we last knew rather than failing the page.
      console.warn('[stripe] could not refresh account status', (e as Error).message)
    }
  }
  return {
    state: connectState(row),
    chargesEnabled: row.stripe_charges_enabled === true,
    payoutsEnabled: row.stripe_payouts_enabled === true,
    detailsSubmitted: row.stripe_details_submitted === true,
    usingPlatformAccount: row.stripe_use_platform_account === true && !(row.stripe_account_id && row.stripe_charges_enabled),
  }
})
