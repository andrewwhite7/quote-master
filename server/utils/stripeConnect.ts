import { createError } from 'h3'

// Stripe Connect Express, the rules in one place. Pure: no database and no
// network in here (callers pass those in), so the fail-closed rules are unit
// tested without Stripe.
//
// Every company takes card payments into its OWN Stripe account (direct
// charges). The platform account is only used by an org with the explicit
// stripe_use_platform_account flag (set by migration, for True Safe).

export const CARD_UNAVAILABLE = 'Online card payments aren’t available for this company yet. Please call us to pay.'

/** The stripe_* columns of an organization, as the server reads them. */
export interface OrgStripeRow {
  stripe_account_id: string | null
  stripe_charges_enabled: boolean | null
  stripe_payouts_enabled: boolean | null
  stripe_details_submitted: boolean | null
  stripe_onboarding_complete: boolean | null
  stripe_livemode: boolean | null
  stripe_use_platform_account: boolean | null
}
export const ORG_STRIPE_COLUMNS = 'stripe_account_id, stripe_charges_enabled, stripe_payouts_enabled, stripe_details_submitted, stripe_onboarding_complete, stripe_livemode, stripe_use_platform_account'

export type PaymentRoute =
  | { kind: 'connected', account: string }
  | { kind: 'legacy-platform' }
  | { kind: 'none', reason: string }

/** Which mode the platform key is in, or null when no usable key is set. */
export function keyLivemode(secretKey: string): boolean | null {
  const k = secretKey.trim()
  if (k.startsWith('sk_test_') || k.startsWith('rk_test_')) return false
  if (k.startsWith('sk_live_') || k.startsWith('rk_live_')) return true
  return null
}

/**
 * Where may this company's card payment go?
 *   connected        own account, charges enabled, same mode as the key
 *   legacy-platform  the explicit flag, and no ready connected account
 *   none             everything else: refuse (never fall back to the platform)
 */
export function decideRoute(org: Partial<OrgStripeRow> | null | undefined, secretKey: string): PaymentRoute {
  const mode = keyLivemode(secretKey)
  if (mode === null) return { kind: 'none', reason: 'stripe-not-configured' }
  if (!org) return { kind: 'none', reason: 'no-org' }
  const account = typeof org.stripe_account_id === 'string' && org.stripe_account_id.startsWith('acct_') ? org.stripe_account_id : null
  let reason = 'not-connected'
  if (account) {
    if (org.stripe_livemode !== mode) reason = 'mode-mismatch'
    else if (org.stripe_charges_enabled !== true) reason = 'charges-disabled'
    else return { kind: 'connected', account }
  }
  // The flag is set by migration only. A ready connected account already won above.
  if (org.stripe_use_platform_account === true) return { kind: 'legacy-platform' }
  return { kind: 'none', reason }
}

export interface StripeForOrgDeps<C> {
  secretKey: () => string
  loadOrg: (orgId: string) => Promise<Partial<OrgStripeRow> | null>
  /** The platform client. Only ever asked for when the route allows it. */
  platformClient: () => C
}

/** The only way checkout code gets a Stripe client. Returns it with the account to act on, or throws 409. */
export function makeStripeForOrg<C>(deps: StripeForOrgDeps<C>) {
  const route = async (orgId: string) => decideRoute(await deps.loadOrg(orgId), deps.secretKey())
  const forOrg = async (orgId: string): Promise<{ client: C, stripeAccount: string | undefined, route: PaymentRoute }> => {
    const r = await route(orgId)
    if (r.kind === 'none') throw createError({ statusCode: 409, statusMessage: CARD_UNAVAILABLE })
    return { client: deps.platformClient(), stripeAccount: r.kind === 'connected' ? r.account : undefined, route: r }
  }
  return { orgPaymentRoute: route, stripeForOrg: forOrg }
}

// ---- Account status

export interface AccountLike {
  charges_enabled?: boolean
  payouts_enabled?: boolean
  details_submitted?: boolean
  livemode?: boolean
}
export interface ConnectFlags {
  stripe_charges_enabled: boolean
  stripe_payouts_enabled: boolean
  stripe_details_submitted: boolean
  stripe_onboarding_complete: boolean
  stripe_livemode?: boolean
}
export function flagsFromAccount(a: AccountLike, fallbackLivemode: boolean | null = null): ConnectFlags {
  const charges = a.charges_enabled === true
  const details = a.details_submitted === true
  return {
    stripe_charges_enabled: charges,
    stripe_payouts_enabled: a.payouts_enabled === true,
    stripe_details_submitted: details,
    stripe_onboarding_complete: details && charges,
    // The account object may not say; then the event or the key's mode does.
    ...(typeof a.livemode === 'boolean' ? { stripe_livemode: a.livemode } : typeof fallbackLivemode === 'boolean' ? { stripe_livemode: fallbackLivemode } : {}),
  }
}
export const CLEARED_FLAGS = { stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_onboarding_complete: false } as const

export type ConnectState = 'not_connected' | 'incomplete' | 'ready' | 'restricted'
export function connectState(org: Partial<OrgStripeRow>): ConnectState {
  if (!org.stripe_account_id) return 'not_connected'
  if (!org.stripe_details_submitted) return 'incomplete'
  return org.stripe_charges_enabled ? 'ready' : 'restricted'
}
