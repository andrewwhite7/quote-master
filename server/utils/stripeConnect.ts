import type Stripe from 'stripe'

// Stripe Connect (Standard accounts, direct charges). Every company takes card
// payments into its own Stripe account. Checkout code gets a Stripe client ONLY
// through stripeForOrg(), which throws for an org that isn't ready. There is no
// silent fallback to the platform account: the only exception is the explicit,
// server-only stripe_use_platform_account flag (set by migration for True Safe).

export const NOT_AVAILABLE_MESSAGE = 'Online card payments aren’t available for this company yet. Please call us to pay.'

export interface OrgStripeRow {
  stripe_account_id: string | null
  stripe_charges_enabled: boolean
  stripe_payouts_enabled: boolean
  stripe_details_submitted: boolean
  stripe_onboarding_complete: boolean
  stripe_livemode: boolean | null
  stripe_use_platform_account: boolean
}

export const ORG_STRIPE_COLUMNS = 'stripe_account_id, stripe_charges_enabled, stripe_payouts_enabled, stripe_details_submitted, stripe_onboarding_complete, stripe_livemode, stripe_use_platform_account'

export type PaymentRoute =
  | { kind: 'connected', account: string }
  | { kind: 'legacy-platform' }
  | { kind: 'none', reason: string }

/**
 * Pure routing decision. A ready connected account (charges enabled, same
 * mode as the key) always wins. Otherwise only the explicit legacy flag allows
 * the platform account. Anything else is refused.
 */
export function decideRoute(row: Partial<OrgStripeRow> | null | undefined, opts: { enabled: boolean, liveKey: boolean }): PaymentRoute {
  if (!opts.enabled) return { kind: 'none', reason: 'stripe-not-configured' }
  if (!row) return { kind: 'none', reason: 'no-org' }
  if (row.stripe_account_id && row.stripe_charges_enabled === true && row.stripe_livemode === opts.liveKey) {
    return { kind: 'connected', account: row.stripe_account_id }
  }
  if (row.stripe_use_platform_account === true) return { kind: 'legacy-platform' }
  if (!row.stripe_account_id) return { kind: 'none', reason: 'not-connected' }
  if (row.stripe_livemode !== opts.liveKey) return { kind: 'none', reason: 'mode-mismatch' }
  return { kind: 'none', reason: 'charges-disabled' }
}

/** Reads the org on the server (never from the request) and decides the route. */
export async function orgPaymentRoute(orgId: string): Promise<PaymentRoute> {
  const { data } = await adminClient().from('organizations').select(ORG_STRIPE_COLUMNS).eq('id', orgId).maybeSingle()
  return decideRoute(data as OrgStripeRow | null, { enabled: stripeEnabled(), liveKey: keyLivemode() })
}

export interface OrgStripe {
  client: Stripe
  /** Set for a connected company: pass as `{ stripeAccount }` on every call. */
  stripeAccount: string | undefined
  route: PaymentRoute
}

/** The ONLY way checkout code gets a Stripe client. Throws 409 when not ready. */
export async function stripeForOrg(orgId: string): Promise<OrgStripe> {
  const route = await orgPaymentRoute(orgId)
  return clientForRoute(route)
}

export function clientForRoute(route: PaymentRoute, platform: () => Stripe = stripe): OrgStripe {
  if (route.kind === 'none') throw createError({ statusCode: 409, statusMessage: NOT_AVAILABLE_MESSAGE })
  return { client: platform(), stripeAccount: route.kind === 'connected' ? route.account : undefined, route }
}

/** Request options for a Stripe call made on behalf of a company. */
export const acct = (o: { stripeAccount?: string }, extra: Stripe.RequestOptions = {}): Stripe.RequestOptions =>
  o.stripeAccount ? { ...extra, stripeAccount: o.stripeAccount } : extra

// ---------------------------------------------------------------- account state

export type ConnectState = 'not_connected' | 'incomplete' | 'ready' | 'restricted'

export function connectState(row: Partial<OrgStripeRow> | null | undefined): ConnectState {
  if (!row?.stripe_account_id) return 'not_connected'
  if (row.stripe_details_submitted && row.stripe_charges_enabled) return 'ready'
  if (row.stripe_details_submitted) return 'restricted'
  return 'incomplete'
}

type AccountFlags = {
  charges_enabled?: boolean
  payouts_enabled?: boolean
  details_submitted?: boolean
  livemode?: boolean
  object?: string
  configuration?: { merchant?: { capabilities?: { card_payments?: { status?: string }, stripe_balance?: { payouts?: { status?: string } } } } }
  /** v1 and v2 requirement objects differ; only v2 `entries` is read. */
  requirements?: unknown
}

function v2Entries(requirements: unknown): Array<{ awaiting_action_from?: string }> | undefined {
  const entries = (requirements as { entries?: Array<{ awaiting_action_from?: string }> } | null | undefined)?.entries
  return Array.isArray(entries) ? entries : undefined
}

function isV2Account(a: AccountFlags): boolean {
  return a.object === 'v2.core.account' || !!a.configuration?.merchant
}

/**
 * The organizations columns that mirror a Stripe account.
 * v1 webhooks still send charges_enabled / details_submitted.
 * Accounts v2 reads card_payments and stripe_balance.payouts, and treats
 * details as submitted when no requirement is waiting on the user.
 */
export function accountColumns(a: AccountFlags) {
  if (isV2Account(a)) {
    const card = a.configuration?.merchant?.capabilities?.card_payments?.status
    const payouts = a.configuration?.merchant?.capabilities?.stripe_balance?.payouts?.status
    const entries = v2Entries(a.requirements)
    const charges = card === 'active'
    const details = entries ? !entries.some((e) => e.awaiting_action_from === 'user') : charges
    return {
      stripe_charges_enabled: charges,
      stripe_payouts_enabled: payouts === 'active',
      stripe_details_submitted: details,
      stripe_onboarding_complete: details && charges,
      ...(typeof a.livemode === 'boolean' ? { stripe_livemode: a.livemode } : {}),
    }
  }
  const charges = a.charges_enabled === true
  const details = a.details_submitted === true
  return {
    stripe_charges_enabled: charges,
    stripe_payouts_enabled: a.payouts_enabled === true,
    stripe_details_submitted: details,
    stripe_onboarding_complete: details && charges,
    ...(typeof a.livemode === 'boolean' ? { stripe_livemode: a.livemode } : {}),
  }
}

/**
 * After the company disconnects (account.application.deauthorized): flags off AND
 * the dead account id cleared, so reconnecting creates a fresh account.
 */
export const clearedColumns = {
  stripe_account_id: null,
  stripe_charges_enabled: false,
  stripe_payouts_enabled: false,
  stripe_details_submitted: false,
  stripe_onboarding_complete: false,
  stripe_livemode: null,
  stripe_connected_at: null,
  stripe_terminal_location_id: null,
}

/**
 * A Standard connected account on Accounts v2: full Stripe Dashboard, the
 * company pays Stripe’s fees (`fees_collector: stripe`), Stripe covers
 * losses, and the merchant configuration requests card payments (direct charges).
 */
export function standardConnectAccount(orgId: string): Stripe.V2.Core.AccountCreateParams {
  return {
    dashboard: 'full',
    identity: { country: 'us' },
    metadata: { orgId },
    defaults: {
      responsibilities: {
        fees_collector: 'stripe',
        losses_collector: 'stripe',
      },
    },
    configuration: {
      merchant: {
        capabilities: {
          card_payments: { requested: true },
        },
      },
    },
    include: ['configuration.merchant', 'requirements'],
  }
}

/** Hosted onboarding link for an Accounts v2 id. v1 account links are not used. */
export function standardOnboardingLink(account: string, returnUrl: string, refreshUrl: string): Stripe.V2.Core.AccountLinkCreateParams {
  return {
    account,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: { return_url: returnUrl, refresh_url: refreshUrl },
    },
  }
}

const CONNECT_NOT_READY = /signed up for Connect|platform profile|register your platform|Connect platform|Accounts v1 for new Connect|enable Accounts v1 support/i

/**
 * A Stripe rejection during Connect onboarding. The client message never
 * includes the raw Stripe text (that can contain an account id). `log` is
 * safe to print: type, code, and message, no secret key.
 */
export function connectOnboardingFailure(err: unknown): { statusCode: number, statusMessage: string, log: string } {
  const e = err as { type?: unknown, code?: unknown, message?: unknown }
  const type = typeof e?.type === 'string' ? e.type : ''
  const code = typeof e?.code === 'string' ? e.code : ''
  const message = typeof e?.message === 'string' ? e.message : ''
  const log = [type, code, message].filter(Boolean).join(' ').slice(0, 500)
  if (CONNECT_NOT_READY.test(message)) {
    return { statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.', log }
  }
  return { statusCode: 502, statusMessage: 'Could not open Stripe. Try again in a moment.', log }
}

/**
 * Origin for Stripe’s return and refresh URLs. https for every public host,
 * including when the request arrived as http because the proxy proto header
 * was not exactly "https". localhost stays http for the e2e stand-in.
 * Returns '' when the origin is not a URL Stripe can send the user back to.
 */
export function connectRedirectBase(origin: string, forwardedProto?: string | null): string {
  let url: URL
  try { url = new URL(origin) } catch { return '' }
  const forwarded = (forwardedProto || '').split(',')[0]?.trim().toLowerCase()
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (forwarded === 'https' || !local) url.protocol = 'https:'
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
  if (!url.hostname || /[\s/]/.test(url.hostname)) return ''
  return url.origin
}

/** Owner/admin of the company, or 403. */
export async function requireOwnerOrAdmin(event: Parameters<typeof caller>[0], orgId: string) {
  const c = await caller(event, orgId)
  if (c.role !== 'owner' && c.role !== 'admin') throw createError({ statusCode: 403, statusMessage: 'Only owners and admins can manage online payments' })
  return c
}
