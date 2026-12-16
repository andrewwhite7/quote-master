import { randomUUID } from 'node:crypto'
import { stripeReturnPath } from '../../../../app/utils/stripeConnectStatus'
import { connectOnboardingFailure, connectRedirectBase, standardConnectAccount, standardOnboardingLink } from '../../../utils/stripeConnect'

// Optional body.entry: where the user started (/settings, /, /onboarding?step=4).
// Exact match against that allowlist, otherwise /settings: no open redirect.
// Owner/admin: start (or continue) connecting the company's own Stripe account
// (Stripe Connect, Standard). Body: { orgId }  →  { url } (Stripe's hosted setup page).
// Never returns the account id.
function forwardedProto(event: { node?: { req?: { headers?: Record<string, unknown> } } }): string {
  const h = event.node?.req?.headers?.['x-forwarded-proto']
  const raw = Array.isArray(h) ? h[0] : h
  return typeof raw === 'string' ? raw : ''
}

async function stripeStep<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const failure = connectOnboardingFailure(err)
    // Server log only. The message can name an account id; it never includes the key.
    console.error('[stripe] connect onboarding', failure.log)
    throw createError({ statusCode: failure.statusCode, statusMessage: failure.statusMessage })
  }
}

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, entry?: string }>(event).catch(() => null)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireOwnerOrAdmin(event, orgId)
  if (!stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.' })
  // Fail before creating an account if Stripe would reject the return URL.
  const origin = connectRedirectBase(appOrigin(event), forwardedProto(event))
  if (!origin) throw createError({ statusCode: 502, statusMessage: 'Could not open Stripe. Try again in a moment.' })
  const s = stripe()
  const db = adminClient()

  const { data: org, error: readError } = await db.from('organizations').select('stripe_account_id, stripe_livemode').eq('id', orgId).maybeSingle()
  if (readError) throw createError({ statusCode: 503, statusMessage: 'Could not open Stripe. Try again in a moment.' })
  if (!org) throw createError({ statusCode: 404, statusMessage: 'Company not found' })
  const liveKey = keyLivemode()

  let account = org.stripe_account_id as string | null
  // An account made with the other key's mode can't be reused (test vs live).
  if (account && org.stripe_livemode !== null && org.stripe_livemode !== liveKey) {
    throw createError({ statusCode: 409, statusMessage: 'This company’s Stripe account was set up in a different mode. Ask support to reset it.' })
  }
  if (!account) {
    const created = await stripeStep(() => s.v2.core.accounts.create(standardConnectAccount(orgId), {
      // Per attempt: a fixed key would replay the dead account for 24h after a deauthorization.
      // The atomic save below still guarantees only one account is kept per company.
      idempotencyKey: `connect-account:${orgId}:${randomUUID()}`,
    }))
    // Atomic: only the first save wins, so two clicks can never leave two accounts.
    const { data: saved, error: saveError } = await db.from('organizations')
      .update({ stripe_account_id: created.id, stripe_livemode: liveKey, stripe_connected_at: new Date().toISOString() })
      .eq('id', orgId).is('stripe_account_id', null).select('stripe_account_id')
    if (saveError) console.error('[stripe] connect onboarding save', saveError.code)
    account = saved?.[0]?.stripe_account_id ?? null
    if (!account) {
      const { data: again } = await db.from('organizations').select('stripe_account_id').eq('id', orgId).maybeSingle()
      account = (again?.stripe_account_id as string | null) ?? null
    }
    if (!account) throw createError({ statusCode: 500, statusMessage: 'Could not start Stripe setup. Please try again.' })
  }

  const link = await stripeStep(() => s.v2.core.accountLinks.create(standardOnboardingLink(
    account,
    `${origin}${stripeReturnPath(body?.entry, 'return')}`,
    `${origin}${stripeReturnPath(body?.entry, 'refresh')}`,
  )))
  return { url: link.url }
})
