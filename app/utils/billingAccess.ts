// Who may use the app, and how a Stripe subscription maps onto that decision.
// Pure: no network, no secrets. The route middleware, Settings, and the
// paywall all use this so they can't drift apart.

/**
 * How long a past_due company keeps access, and how long an offline billing
 * snapshot is trusted. Change this one number if the grace period changes.
 */
export const BILLING_GRACE_DAYS = 3
export const BILLING_GRACE_MS = BILLING_GRACE_DAYS * 24 * 60 * 60 * 1000

/** First subscription trial when STRIPE_TRIAL_DAYS is unset. */
export const DEFAULT_TRIAL_DAYS = 14

/** Stripe rejects a trial longer than two years. */
const MAX_TRIAL_DAYS = 730

export interface CompanyBilling {
  compTrialEnd?: string | null
  comped: boolean
  status: string | null
  currentPeriodEnd: string | null
  trialEnd: string | null
  pastDueSince: string | null
  hadSubscription: boolean
  cancelAtPeriodEnd: boolean
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
}

export function emptyBilling(): CompanyBilling {
  return {
    comped: false,
    compTrialEnd: null,
    status: null,
    currentPeriodEnd: null,
    trialEnd: null,
    pastDueSince: null,
    hadSubscription: false,
    cancelAtPeriodEnd: false,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
  }
}

/**
 * Comped companies, and subscriptions that are active or trialing, may use
 * the app. past_due may use it until the grace period after pastDueSince.
 * Anything else (including a missing row) may not. Cancel at period end stays
 * `active` in Stripe until the period actually ends, so access continues
 * until then.
 */
export function companyHasAccess(row: Pick<CompanyBilling, 'comped' | 'compTrialEnd' | 'status' | 'pastDueSince'> | null, now = Date.now()): boolean {
  if (!row) return false
  if (row.comped || inCompTrial(row, now)) return true
  if (row.status === 'active' || row.status === 'trialing') return true
  if (row.status === 'past_due' && row.pastDueSince) {
    const since = Date.parse(row.pastDueSince)
    if (Number.isNaN(since)) return false
    return now <= since + BILLING_GRACE_MS
  }
  return false
}

export type BillingReadResult = { ok: true, row: CompanyBilling | null } | { ok: false }

/** allowed / denied when we know; unknown when the read failed and nothing is cached. */
export type BillingAccessState = 'allowed' | 'denied' | 'unknown'

/**
 * A successful read is authoritative, including "no billing row". A saved
 * snapshot is used when the read fails. With neither, access is unknown.
 */
export function billingAccessState(
  read: BillingReadResult,
  cached: CompanyBilling | null,
  now = Date.now(),
): BillingAccessState {
  if (read.ok) return companyHasAccess(read.row, now) ? 'allowed' : 'denied'
  if (cached) return companyHasAccess(cached, now) ? 'allowed' : 'denied'
  return 'unknown'
}

/**
 * A failed read must not lock a garage that has no signal and no saved
 * answer. A saved "no" still locks. A successful read is authoritative,
 * including "no billing row". Unknown stays open so a paying company is
 * not bounced to /billing on a transient hiccup.
 */
export function billingAccessDecision(
  read: BillingReadResult,
  cached: CompanyBilling | null,
  now = Date.now(),
): boolean {
  return billingAccessState(read, cached, now) !== 'denied'
}

/** True only when a successful read or a saved snapshot grants access. */
export function billingAccessConfirmed(
  read: BillingReadResult,
  cached: CompanyBilling | null,
  now = Date.now(),
): boolean {
  return billingAccessState(read, cached, now) === 'allowed'
}

/**
 * After onboarding, a brand-new company must land on /billing unless access
 * is confirmed. Unknown (failed first read, no cache) is treated as no access
 * so a slow connection cannot flash Today.
 */
export function postOnboardingDestination(state: BillingAccessState): '/' | '/billing' {
  return state === 'allowed' ? '/' : '/billing'
}

/** Customer pages and sign-in stay reachable. `/settings` is not included. */
const UNGATED = ['/view', '/s', '/pay', '/c', '/sms-privacy', '/login', '/confirm', '/signup', '/onboarding']

export function isUngatedPath(path: string): boolean {
  return UNGATED.some((p) => path === p || path.startsWith(p + '/'))
}

function isPurchasePath(path: string): boolean {
  return path === '/subscribe' || path.startsWith('/subscribe/') || path.startsWith('/billing/')
}

/**
 * Where the billing gate sends this visit.
 * An inactive company goes to `/billing`. On the web that page is the paywall.
 * On native it is the status screen, so a purchase path never continues to
 * checkout. An active company leaves `/billing` for home.
 * `confirmedAccess` must be true before leaving `/billing`. Fail-open
 * (`hasAccess` true because the read is unknown) keeps a new company on the
 * paywall instead of yanking them to Today.
 */
export function billingGateTarget(
  path: string,
  hasAccess: boolean,
  native: boolean,
  confirmedAccess = hasAccess,
): '/' | '/billing' | null {
  if (isUngatedPath(path)) return null
  if (native && isPurchasePath(path)) return confirmedAccess ? '/' : '/billing'
  if (!hasAccess && path !== '/billing') return '/billing'
  if (confirmedAccess && path === '/billing') return '/'
  return null
}

export function trialDaysFromEnv(raw: string | undefined | null): number {
  if (raw == null || raw.trim() === '') return DEFAULT_TRIAL_DAYS
  const n = Number(raw.trim())
  if (!Number.isInteger(n) || n < 0 || n > MAX_TRIAL_DAYS) return DEFAULT_TRIAL_DAYS
  return n
}

/**
 * Trial length to put on Checkout, or null when this company should not get
 * one. A first subscription gets the trial. A canceled one does not, and
 * neither does a company that already reached a real subscription. Closing
 * Checkout before the trial starts does not use it up.
 */
export function shouldGrantTrial(
  row: Pick<CompanyBilling, 'hadSubscription' | 'status' | 'compTrialEnd'> | null,
  configuredDays: number,
): number | null {
  if (!Number.isInteger(configuredDays) || configuredDays <= 0) return null
  if (row?.status === 'canceled') return null
  if (row?.compTrialEnd || row?.hadSubscription) return null
  return configuredDays
}

/**
 * A new Checkout Session, rather than the portal for a subscription that
 * still exists. past_due, unpaid, paused, and incomplete are updated in the
 * portal. Canceled, expired, or missing subscriptions start Checkout.
 */
export function needsNewSubscription(row: CompanyBilling | null): boolean {
  if (!row) return true
  if (row.comped) return false
  if (!row.stripeSubscriptionId) return true
  return row.status == null || row.status === 'canceled' || row.status === 'incomplete_expired'
}

export type CheckoutStep = 'checkout' | 'portal' | 'covered' | 'current'

/**
 * What the server should do. A locked company (no access, subscription still
 * open) gets the portal, never a 409 with nowhere to go. A current
 * subscription is left alone. A covered company does not need Checkout.
 */
export function checkoutNextStep(row: CompanyBilling | null, now = Date.now()): CheckoutStep {
  if (row?.comped) return 'covered'
  if (needsNewSubscription(row)) return 'checkout'
  if (!companyHasAccess(row, now)) return 'portal'
  return 'current'
}

/** The paywall button. Locked owners with an open subscription manage it here. */
export function paywallAction(row: CompanyBilling | null, now = Date.now()): 'subscribe' | 'portal' {
  return checkoutNextStep(row, now) === 'portal' ? 'portal' : 'subscribe'
}

/** Active, trialing, and incomplete subscriptions must not start another Checkout. */
export function checkoutBlockedStatus(row: CompanyBilling | null): 'active' | 'trialing' | 'incomplete' | null {
  if (!row?.stripeSubscriptionId) return null
  if (row.status === 'active' || row.status === 'trialing' || row.status === 'incomplete') return row.status
  return null
}

/** One Stripe idempotency key per company and checkout attempt. */
export function checkoutIdempotencyKey(orgId: string, previousSessionId: string | null): string {
  return `company-sub:${orgId}:${previousSessionId ?? 'first'}`
}

export function inCompTrial(row: Pick<CompanyBilling, 'comped' | 'compTrialEnd'> | null, now = Date.now()): boolean {
  return !!row?.compTrialEnd && !row.comped && now < Date.parse(row.compTrialEnd)
}

export function billingStatusLabel(row: CompanyBilling | null): string {
  if (!row || row.comped) return row?.comped ? 'Active' : 'Not subscribed'
  if (inCompTrial(row)) return 'Free trial'
  switch (row.status) {
    case 'active': return 'Active'
    case 'trialing': return 'Free trial'
    case 'past_due': return 'Payment due'
    case 'canceled': return 'Canceled'
    case 'unpaid': return 'Unpaid'
    case 'paused': return 'Paused'
    default: return 'Not subscribed'
  }
}

export function formatBillingDate(iso: string, timeZone?: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', ...(timeZone ? { timeZone } : {}),
  }).format(d)
}

/** "Trial ends Mar 1, 2027", or null when this company is not in a trial. */
export function trialEndsLabel(row: CompanyBilling | null, timeZone?: string): string | null {
  if (!row || row.comped) return null
  const local = inCompTrial(row)
  if (!local && row.status !== 'trialing') return null
  const iso = local ? row.compTrialEnd : row.trialEnd || row.currentPeriodEnd
  if (!iso) return 'Trial ends soon'
  const date = formatBillingDate(iso, timeZone)
  return date ? `Trial ends ${date}` : null
}

/** "Cancels on Jul 1, 2026" when the customer canceled at period end. */
export function cancelsOnLabel(row: CompanyBilling | null, timeZone?: string): string | null {
  if (!row?.cancelAtPeriodEnd || row.comped) return null
  const iso = row.currentPeriodEnd || row.trialEnd
  if (!iso) return 'Cancels at the end of the period'
  const date = formatBillingDate(iso, timeZone)
  return date ? `Cancels on ${date}` : null
}

export function nextBillLabel(row: CompanyBilling | null, timeZone?: string): string | null {
  if (!row || row.comped || row.cancelAtPeriodEnd) return null
  if (row.status !== 'active' || !row.currentPeriodEnd) return null
  const date = formatBillingDate(row.currentPeriodEnd, timeZone)
  return date ? `Next bill date ${date}` : null
}

/**
 * The line under the price. A missing price does not block Subscribe.
 * With no trial, the price is already the heading, so this stays empty.
 */
export function paywallTerms(priceLabel: string | null, trialDays: number | null, row: CompanyBilling | null): string {
  const trial = trialDays == null ? null : shouldGrantTrial(row, trialDays)
  if (!priceLabel) return trial ? `${trial} days free. Price is shown at checkout.` : 'Price is shown at checkout.'
  if (!trial) return ''
  return `${trial} days free, then ${priceLabel}. Cancel any time before then and you pay nothing.`
}

/** Last moment of the past_due grace window, for the Settings note. */
export function graceEndsLabel(row: CompanyBilling | null, timeZone?: string): string | null {
  if (!row || row.status !== 'past_due' || !row.pastDueSince) return null
  const since = Date.parse(row.pastDueSince)
  if (Number.isNaN(since)) return null
  const date = formatBillingDate(new Date(since + BILLING_GRACE_MS).toISOString(), timeZone)
  return date ? `Access continues until ${date}` : null
}

/** Display copy from a Stripe Price. The amount is whatever Stripe returned. */
export function formatRecurringPrice(
  unitAmount: number | null | undefined,
  currency: string | null | undefined,
  interval: string | null | undefined,
  intervalCount: number | null | undefined,
): string | null {
  if (unitAmount == null || !currency) return null
  let amount: string
  try {
    amount = new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(unitAmount / 100)
  } catch {
    return null
  }
  const count = intervalCount && intervalCount > 0 ? intervalCount : 1
  if (!interval) return amount
  if (count === 1) return `${amount} per ${interval}`
  return `${amount} every ${count} ${interval}s`
}

const CACHE_PREFIX = 'qm.billing.'

export function billingCacheKey(orgId: string): string {
  return CACHE_PREFIX + orgId
}

export function serializeBilling(row: CompanyBilling, savedAt = new Date().toISOString()): string {
  return JSON.stringify({ savedAt, row })
}

/** A snapshot with no time, or older than the grace window, is unknown. It does not count as access. */
export function billingFromCache(raw: string | null, now = Date.now()): CompanyBilling | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as { savedAt?: unknown, row?: Partial<CompanyBilling> }
    if (typeof parsed?.savedAt !== 'string' || !parsed.row || typeof parsed.row.comped !== 'boolean') return null
    const saved = Date.parse(parsed.savedAt)
    if (Number.isNaN(saved) || now - saved > BILLING_GRACE_MS) return null
    const v = parsed.row
    if (typeof v.comped !== 'boolean') return null
    return {
      ...emptyBilling(),
      comped: v.comped,
      compTrialEnd: v.compTrialEnd ?? null,
      hadSubscription: v.hadSubscription === true,
      stripeCustomerId: v.stripeCustomerId ?? null,
      stripeSubscriptionId: v.stripeSubscriptionId ?? null,
      status: v.status ?? null,
      currentPeriodEnd: v.currentPeriodEnd ?? null,
      trialEnd: v.trialEnd ?? null,
      pastDueSince: v.pastDueSince ?? null,
      cancelAtPeriodEnd: v.cancelAtPeriodEnd === true,
    }
  } catch {
    return null
  }
}

export function clearBillingCacheStorage(storage: { length: number, key(index: number): string | null, removeItem(key: string): void }) {
  const drop: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith(CACHE_PREFIX)) drop.push(key)
  }
  for (const key of drop) storage.removeItem(key)
}
