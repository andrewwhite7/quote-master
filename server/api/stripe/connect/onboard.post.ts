import { randomUUID } from 'node:crypto'
import { stripeReturnPath } from '../../../../app/utils/stripeConnectStatus'

// Optional body.entry: where the user started (/settings, /, /onboarding?step=4).
// Exact match against that allowlist, otherwise /settings: no open redirect.
// Owner/admin: start (or continue) connecting the company's own Stripe account
// (Stripe Connect, Standard). Body: { orgId }  →  { url } (Stripe's hosted setup page).
// Never returns the account id.
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, entry?: string }>(event).catch(() => null)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireOwnerOrAdmin(event, orgId)
  if (!stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.' })
  const s = stripe()
  const db = adminClient()

  const { data: org } = await db.from('organizations').select('stripe_account_id, stripe_livemode').eq('id', orgId).maybeSingle()
  if (!org) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  const liveKey = keyLivemode()

  let account = org.stripe_account_id as string | null
  // An account made with the other key's mode can't be reused (test vs live).
  if (account && org.stripe_livemode !== null && org.stripe_livemode !== liveKey) {
    throw createError({ statusCode: 409, statusMessage: 'This company’s Stripe account was set up in a different mode. Ask support to reset it.' })
  }
  if (!account) {
    const created = await s.accounts.create({
      type: 'standard',
      country: 'US',
      metadata: { orgId },
    // Per attempt: a fixed key would replay the dead account for 24h after a deauthorization.
    // The atomic save below still guarantees only one account is kept per company.
    }, { idempotencyKey: `connect-account:${orgId}:${randomUUID()}` })
    // Atomic: only the first save wins, so two clicks can never leave two accounts.
    const { data: saved } = await db.from('organizations')
      .update({ stripe_account_id: created.id, stripe_livemode: liveKey, stripe_connected_at: new Date().toISOString() })
      .eq('id', orgId).is('stripe_account_id', null).select('stripe_account_id')
    account = saved?.[0]?.stripe_account_id ?? null
    if (!account) {
      const { data: again } = await db.from('organizations').select('stripe_account_id').eq('id', orgId).maybeSingle()
      account = (again?.stripe_account_id as string | null) ?? null
    }
    if (!account) throw createError({ statusCode: 500, statusMessage: 'Could not start Stripe setup. Please try again.' })
  }

  const origin = appOrigin(event)
  const link = await s.accountLinks.create({
    account,
    type: 'account_onboarding',
    return_url: `${origin}${stripeReturnPath(body?.entry, 'return')}`,
    refresh_url: `${origin}${stripeReturnPath(body?.entry, 'refresh')}`,
  })
  return { url: link.url }
})
