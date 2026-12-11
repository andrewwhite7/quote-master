// Stripe subscription events → the company billing row. Pure, so the tests
// exercise the real mapping. Signature checks live next to this and use
// Stripe's own webhook helper (no stand-in).

import type { CompanyBilling } from '../../app/utils/billingAccess'
import { emptyBilling } from '../../app/utils/billingAccess'

export interface BillingPatch {
  stripeCustomerId?: string | null
  stripeSubscriptionId?: string | null
  status?: string | null
  currentPeriodEnd?: string | null
  trialEnd?: string | null
  hadSubscription?: boolean
  cancelAtPeriodEnd?: boolean
  /** When this Stripe subscription was created. Null when unknown. */
  subscriptionCreated?: string | null
  /** When this write happened. Not used to drop an older event. */
  eventAt: string
}

export function idOf(value: string | { id?: string | null } | null | undefined): string | null {
  if (!value) return null
  if (typeof value === 'string') return value
  return value.id ?? null
}

export function unixIso(sec: number | null | undefined): string | null {
  if (sec == null || !Number.isFinite(sec)) return null
  return new Date(sec * 1000).toISOString()
}

/** Stripe `created` is unix seconds, so the ISO form has no fractional dot. */
export function eventStamp(created: number): string {
  return new Date(created * 1000).toISOString().replace('.000Z', 'Z')
}

/**
 * The subscription Stripe just returned, written over whatever we had.
 * Event order and `event.created` do not matter: two events in the same
 * second, or an older one arriving last, both store this live object.
 * `live` null means Stripe no longer has that subscription. The id on the
 * patch stays empty so the caller can set the id that disappeared; it must
 * not be replaced with the company's current subscription.
 */
export function billingFromLiveSubscription(
  current: CompanyBilling | null,
  live: SubscriptionLike | null,
  eventAt: string,
): { billing: CompanyBilling, patch: Omit<BillingPatch, 'eventAt'> } {
  if (!live) {
    const patch: Omit<BillingPatch, 'eventAt'> = {
      status: 'canceled',
      hadSubscription: true,
      stripeSubscriptionId: null,
      stripeCustomerId: current?.stripeCustomerId ?? null,
    }
    return { billing: nextBilling(current, { ...patch, eventAt }), patch }
  }
  const patch = patchFromSubscription(live)
  return { billing: nextBilling(current, { ...patch, eventAt }), patch }
}

/** Statuses that mean the company has started a subscription, so no second trial. */
const TRIAL_USED = new Set(['trialing', 'active', 'past_due', 'unpaid', 'paused'])

/**
 * Fold one event into the saved row. Comped is never cleared. A second
 * past_due event does not restart the grace clock. had_subscription sticks
 * once a real status has been seen (not a Checkout that was never finished).
 */
export function nextBilling(current: CompanyBilling | null, patch: BillingPatch): CompanyBilling {
  const base = current ?? emptyBilling()
  const status = patch.status !== undefined ? patch.status : base.status
  const stripeSubscriptionId = patch.stripeSubscriptionId !== undefined
    ? (patch.stripeSubscriptionId ?? base.stripeSubscriptionId)
    : base.stripeSubscriptionId
  const stripeCustomerId = patch.stripeCustomerId !== undefined
    ? (patch.stripeCustomerId ?? base.stripeCustomerId)
    : base.stripeCustomerId
  let pastDueSince = base.pastDueSince
  if (status !== 'past_due') pastDueSince = null
  else if (base.status !== 'past_due') pastDueSince = patch.eventAt
  else pastDueSince = base.pastDueSince ?? patch.eventAt
  return {
    comped: base.comped,
    status,
    currentPeriodEnd: patch.currentPeriodEnd !== undefined ? patch.currentPeriodEnd : base.currentPeriodEnd,
    trialEnd: patch.trialEnd !== undefined ? patch.trialEnd : base.trialEnd,
    pastDueSince,
    hadSubscription: base.hadSubscription || TRIAL_USED.has(status ?? ''),
    cancelAtPeriodEnd: patch.cancelAtPeriodEnd !== undefined ? patch.cancelAtPeriodEnd === true : base.cancelAtPeriodEnd,
    stripeCustomerId,
    stripeSubscriptionId,
  }
}

export interface SubscriptionLike {
  id?: string | null
  customer?: string | { id?: string | null } | null
  status?: string | null
  created?: number | null
  trial_end?: number | null
  cancel_at_period_end?: boolean | null
  current_period_end?: number | null
  metadata?: { orgId?: string | null, kind?: string | null } | null
  items?: { data?: Array<{ current_period_end?: number | null }> | null } | null
}

export function subscriptionPeriodEnd(sub: SubscriptionLike): string | null {
  const sec = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end ?? null
  return unixIso(sec)
}

export function patchFromSubscription(sub: SubscriptionLike): Omit<BillingPatch, 'eventAt'> {
  return {
    stripeCustomerId: idOf(sub.customer),
    stripeSubscriptionId: sub.id ?? null,
    status: sub.status ?? null,
    currentPeriodEnd: subscriptionPeriodEnd(sub),
    trialEnd: unixIso(sub.trial_end),
    hadSubscription: true,
    cancelAtPeriodEnd: sub.cancel_at_period_end === true,
    subscriptionCreated: unixIso(sub.created),
  }
}

export interface CheckoutLike {
  mode?: string | null
  customer?: string | { id?: string | null } | null
  subscription?: string | { id?: string | null } | null
  metadata?: { orgId?: string | null, kind?: string | null, invoiceId?: string | null } | null
}

/** Invoice payments also arrive as checkout.session.completed. Those are not subscriptions. */
export function isCompanySubscriptionCheckout(session: CheckoutLike): boolean {
  if (session.metadata?.invoiceId || session.mode === 'payment') return false
  return session.mode === 'subscription' || session.metadata?.kind === 'company_subscription'
}

export interface InvoiceLike {
  subscription?: string | { id?: string | null } | null
  customer?: string | { id?: string | null } | null
  parent?: {
    subscription_details?: { subscription?: string | { id?: string | null } | null } | null
  } | null
}

export function invoiceSubscriptionId(invoice: InvoiceLike): string | null {
  return idOf(invoice.subscription) ?? idOf(invoice.parent?.subscription_details?.subscription)
}

/**
 * A failed subscription renewal. One-time invoice payments (no subscription)
 * are ignored. canceled / unpaid / incomplete_expired are not pulled back to
 * past_due, which would reopen the grace window.
 */
export function paymentFailedNextStatus(currentStatus: string | null): 'past_due' | null {
  if (currentStatus === 'canceled' || currentStatus === 'unpaid' || currentStatus === 'incomplete_expired') return null
  return 'past_due'
}

export function patchFromPaymentFailed(invoice: InvoiceLike, currentStatus: string | null): Omit<BillingPatch, 'eventAt'> | null {
  if (!invoiceSubscriptionId(invoice)) return null
  const status = paymentFailedNextStatus(currentStatus)
  if (!status) return null
  return { status }
}
