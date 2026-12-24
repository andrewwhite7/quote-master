import { describe, expect, it } from 'vitest'
import {
  BILLING_GRACE_MS,
  DEFAULT_TRIAL_DAYS,
  billingAccessConfirmed,
  billingAccessDecision,
  billingAccessState,
  billingFromCache,
  billingGateTarget,
  postOnboardingDestination,
  billingStatusLabel,
  cancelsOnLabel,
  checkoutBlockedStatus,
  checkoutIdempotencyKey,
  checkoutNextStep,
  companyHasAccess,
  emptyBilling,
  formatBillingDate,
  formatRecurringPrice,
  graceEndsLabel,
  isUngatedPath,
  needsNewSubscription,
  nextBillLabel,
  paywallAction,
  paywallTerms,
  serializeBilling,
  shouldGrantTrial,
  trialDaysFromEnv,
  trialEndsLabel,
  type CompanyBilling,
} from '../../app/utils/billingAccess'
import {
  billingFromLiveSubscription,
  eventStamp,
  invoiceSubscriptionId,
  isCompanySubscriptionCheckout,
  nextBilling,
  patchFromPaymentFailed,
  patchFromSubscription,
  paymentFailedNextStatus,
} from '../../server/utils/billingMap'

const T0 = Date.parse('2026-06-01T00:00:00.000Z')

function row(partial: Partial<CompanyBilling> = {}): CompanyBilling {
  return { ...emptyBilling(), ...partial }
}

describe('company access gate', () => {
  it('lets comped companies through in every status, and blocks a missing row', () => {
    expect(companyHasAccess(null)).toBe(false)
    expect(companyHasAccess(row({ comped: true, status: 'canceled' }))).toBe(true)
    expect(companyHasAccess(row({ comped: true, status: null }))).toBe(true)
    expect(companyHasAccess(row({ comped: true, status: 'unpaid' }))).toBe(true)
  })

  it('treats active and trialing as allowed', () => {
    expect(companyHasAccess(row({ status: 'active' }))).toBe(true)
    expect(companyHasAccess(row({ status: 'trialing' }))).toBe(true)
  })

  it('allows past_due only inside the grace window', () => {
    const billing = row({ status: 'past_due', pastDueSince: new Date(T0).toISOString() })
    expect(companyHasAccess(billing, T0)).toBe(true)
    expect(companyHasAccess(billing, T0 + BILLING_GRACE_MS)).toBe(true)
    expect(companyHasAccess(billing, T0 + BILLING_GRACE_MS + 1)).toBe(false)
    expect(companyHasAccess(row({ status: 'past_due', pastDueSince: null }), T0)).toBe(false)
    expect(companyHasAccess(row({ status: 'past_due', pastDueSince: 'not-a-date' }), T0)).toBe(false)
  })

  it('blocks ended, unpaid, and unfinished subscriptions', () => {
    for (const status of ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused', null]) {
      expect(companyHasAccess(row({ status, currentPeriodEnd: '2099-01-01T00:00:00.000Z' }))).toBe(false)
    }
  })

  it('sends an inactive native company to the status screen, not checkout', () => {
    expect(billingGateTarget('/', false, true)).toBe('/billing')
    expect(billingGateTarget('/settings', false, true)).toBe('/billing')
    expect(billingGateTarget('/settings', false, false)).toBe('/billing')
    expect(billingGateTarget('/billing', true, false, true)).toBe('/')
    expect(billingGateTarget('/subscribe', false, true)).toBe('/billing')
    expect(billingGateTarget('/billing/checkout', false, true)).toBe('/billing')
    expect(billingGateTarget('/billing', false, true)).toBeNull()
    expect(billingGateTarget('/billing', true, true)).toBe('/')
    expect(billingGateTarget('/jobs', false, false)).toBe('/billing')
  })

  it('uses a saved denial when the read fails, and stays open when nothing is known', () => {
    const denied = row({ status: 'canceled' })
    const allowed = row({ status: 'active' })
    expect(billingAccessDecision({ ok: false }, denied)).toBe(false)
    expect(billingAccessDecision({ ok: false }, allowed)).toBe(true)
    expect(billingAccessDecision({ ok: false }, null)).toBe(true)
    expect(billingAccessDecision({ ok: true, row: null }, allowed)).toBe(false)
    expect(billingAccessDecision({ ok: true, row: allowed }, denied)).toBe(true)
  })

  it('sends a brand-new org to /billing when the first read fails or the row is missing', () => {
    expect(billingAccessState({ ok: false }, null)).toBe('unknown')
    expect(billingAccessConfirmed({ ok: false }, null)).toBe(false)
    expect(postOnboardingDestination(billingAccessState({ ok: false }, null))).toBe('/billing')
    expect(billingAccessState({ ok: true, row: null }, null)).toBe('denied')
    expect(postOnboardingDestination(billingAccessState({ ok: true, row: null }, null))).toBe('/billing')
    expect(billingAccessState({ ok: true, row: emptyBilling() }, null)).toBe('denied')
    // Fail-open still keeps an unknown visit on an app page, but /billing stays put.
    expect(billingGateTarget('/', true, false, false)).toBeNull()
    expect(billingGateTarget('/billing', true, false, false)).toBeNull()
  })

  it('never treats a paying, comped, trialing, or offline cached company as locked', () => {
    const paying = row({ status: 'active' })
    const trialing = row({ status: 'trialing' })
    const comped = row({ comped: true })
    for (const allowed of [paying, trialing, comped]) {
      expect(billingAccessState({ ok: false }, allowed)).toBe('allowed')
      expect(billingAccessDecision({ ok: false }, allowed)).toBe(true)
      expect(billingAccessConfirmed({ ok: false }, allowed)).toBe(true)
      expect(billingGateTarget('/', true, false, true)).toBeNull()
      expect(billingGateTarget('/settings', true, false, true)).toBeNull()
      expect(postOnboardingDestination(billingAccessState({ ok: true, row: allowed }, null))).toBe('/')
    }
    // Offline with a saved grant: the cached row is the read result.
    expect(billingAccessState({ ok: true, row: paying }, paying)).toBe('allowed')
    expect(billingGateTarget('/billing', true, false, true)).toBe('/')
  })

  it('keeps sign-in and customer links open, and gates the app', () => {
    expect(isUngatedPath('/login')).toBe(true)
    expect(isUngatedPath('/signup')).toBe(true)
    expect(isUngatedPath('/onboarding')).toBe(true)
    expect(isUngatedPath('/confirm')).toBe(true)
    expect(isUngatedPath('/pay/abc')).toBe(true)
    expect(isUngatedPath('/s/abc')).toBe(true)
    expect(isUngatedPath('/c/abc')).toBe(true)
    expect(isUngatedPath('/customers')).toBe(false)
    expect(isUngatedPath('/view')).toBe(true)
    expect(isUngatedPath('/sms-privacy')).toBe(true)
    expect(isUngatedPath('/settings')).toBe(false)
    expect(isUngatedPath('/billing')).toBe(false)
    expect(isUngatedPath('/')).toBe(false)
    expect(isUngatedPath('/payments')).toBe(false)
  })
})

describe('trial offer', () => {
  it('defaults to 14 days and honors a configured length, including zero', () => {
    expect(trialDaysFromEnv(undefined)).toBe(DEFAULT_TRIAL_DAYS)
    expect(trialDaysFromEnv('')).toBe(14)
    expect(trialDaysFromEnv('30')).toBe(30)
    expect(trialDaysFromEnv('0')).toBe(0)
    expect(trialDaysFromEnv('nope')).toBe(14)
    expect(trialDaysFromEnv('-3')).toBe(14)
    expect(trialDaysFromEnv('731')).toBe(14)
  })

  it('grants one trial, and none after the company has had a subscription', () => {
    expect(shouldGrantTrial(null, 14)).toBe(14)
    expect(shouldGrantTrial(row(), 14)).toBe(14)
    expect(shouldGrantTrial(row({ hadSubscription: true }), 14)).toBe(null)
    expect(shouldGrantTrial(row({ stripeSubscriptionId: 'sub_incomplete', status: 'incomplete' }), 14)).toBe(14)
    expect(shouldGrantTrial(row(), 0)).toBe(null)
  })

  it('starts a new checkout only when there is no live subscription', () => {
    expect(needsNewSubscription(null)).toBe(true)
    expect(paywallAction(null)).toBe('subscribe')
    expect(needsNewSubscription(row({ comped: true }))).toBe(false)
    expect(needsNewSubscription(row())).toBe(true)
    expect(needsNewSubscription(row({ status: 'trialing', stripeSubscriptionId: 'sub_1' }))).toBe(false)
    expect(needsNewSubscription(row({ status: 'active', stripeSubscriptionId: 'sub_1' }))).toBe(false)
    expect(needsNewSubscription(row({ status: 'past_due', stripeSubscriptionId: 'sub_1' }))).toBe(false)
    expect(needsNewSubscription(row({ status: 'canceled', stripeSubscriptionId: 'sub_1' }))).toBe(true)
    expect(needsNewSubscription(row({ status: 'incomplete', stripeSubscriptionId: 'sub_1' }))).toBe(false)
  })

  it('gives every locked state a portal path, and a new checkout only when the subscription is gone', () => {
    const now = Date.parse('2026-08-01T00:00:00.000Z')
    const pastGrace = '2026-06-01T00:00:00.000Z'
    for (const status of ['unpaid', 'paused', 'incomplete'] as const) {
      const billing = row({ status, stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' })
      expect(companyHasAccess(billing, now)).toBe(false)
      expect(paywallAction(billing, now)).toBe('portal')
      expect(checkoutNextStep(billing, now)).toBe('portal')
    }
    const overdue = row({ status: 'past_due', pastDueSince: pastGrace, stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1' })
    expect(companyHasAccess(overdue, now)).toBe(false)
    expect(paywallAction(overdue, now)).toBe('portal')
    const canceled = row({ status: 'canceled', stripeSubscriptionId: 'sub_1', hadSubscription: true })
    expect(paywallAction(canceled, now)).toBe('subscribe')
    expect(shouldGrantTrial(canceled, 14)).toBeNull()
    expect(checkoutNextStep(row(), now)).toBe('checkout')
    expect(shouldGrantTrial(row(), 14)).toBe(14)
  })

  it('refuses a second checkout while one is active, trialing, or incomplete', () => {
    expect(checkoutBlockedStatus(row({ status: 'active', stripeSubscriptionId: 'sub_1' }))).toBe('active')
    expect(checkoutBlockedStatus(row({ status: 'trialing', stripeSubscriptionId: 'sub_1' }))).toBe('trialing')
    expect(checkoutBlockedStatus(row({ status: 'incomplete', stripeSubscriptionId: 'sub_1' }))).toBe('incomplete')
    expect(checkoutBlockedStatus(row({ status: 'canceled', stripeSubscriptionId: 'sub_1' }))).toBeNull()
    expect(checkoutBlockedStatus(row())).toBeNull()
    expect(checkoutIdempotencyKey('org-1', null)).toBe('company-sub:org-1:first')
    expect(checkoutIdempotencyKey('org-1', 'cs_prev')).toBe('company-sub:org-1:cs_prev')
  })
})

describe('billing copy', () => {
  it('formats the price Stripe returned and names the trial end', () => {
    expect(formatRecurringPrice(5000, 'usd', 'month', 1)).toBe('$50.00 per month')
    expect(formatRecurringPrice(1234, 'usd', 'month', 1)).toBe('$12.34 per month')
    expect(formatRecurringPrice(2000, 'usd', 'year', 1)).toBe('$20.00 per year')
    expect(formatRecurringPrice(null, 'usd', 'month', 1)).toBeNull()

    const trial = row({ status: 'trialing', trialEnd: '2026-06-15T15:00:00.000Z' })
    expect(trialEndsLabel(trial, 'UTC')).toBe(`Trial ends ${formatBillingDate('2026-06-15T15:00:00.000Z', 'UTC')}`)
    expect(trialEndsLabel(row({ status: 'active', trialEnd: '2026-06-15T15:00:00.000Z' }), 'UTC')).toBeNull()
    expect(trialEndsLabel(row({ comped: true, status: 'trialing', trialEnd: '2026-06-15T15:00:00.000Z' }), 'UTC')).toBeNull()

    const active = row({ status: 'active', currentPeriodEnd: '2026-07-01T00:00:00.000Z' })
    expect(nextBillLabel(active, 'UTC')).toBe('Next bill date Jul 1, 2026')
    const ending = row({ status: 'active', currentPeriodEnd: '2026-07-01T00:00:00.000Z', cancelAtPeriodEnd: true })
    expect(cancelsOnLabel(ending, 'UTC')).toBe('Cancels on Jul 1, 2026')
    expect(nextBillLabel(ending, 'UTC')).toBeNull()
    expect(paywallTerms('$50.00 per month', 14, row())).toBe('14 days free, then $50.00 per month. Cancel any time before then and you pay nothing.')
    expect(paywallTerms('$50.00 per month', 14, row({ hadSubscription: true }))).toBe('')
    expect(paywallTerms(null, 14, row())).toBe('14 days free. Price is shown at checkout.')
    expect(paywallTerms(null, null, row({ status: 'canceled', hadSubscription: true }))).toBe('Price is shown at checkout.')
    expect(billingStatusLabel(row({ status: 'trialing' }))).toBe('Free trial')
    expect(billingStatusLabel(row({ comped: true, status: 'canceled' }))).toBe('Active')
    expect(graceEndsLabel(row({ status: 'past_due', pastDueSince: '2026-06-01T00:00:00.000Z' }), 'UTC')).toBe('Access continues until Jun 4, 2026')
  })

  it('round-trips the saved billing snapshot and forgets one older than the grace window', () => {
    const billing = row({ status: 'trialing', hadSubscription: true, trialEnd: '2026-06-15T00:00:00.000Z', stripeCustomerId: 'cus_1' })
    const now = Date.parse('2026-06-10T00:00:00.000Z')
    expect(billingFromCache(serializeBilling(billing, '2026-06-10T00:00:00.000Z'), now)).toEqual(billing)
    expect(billingFromCache(serializeBilling(billing, '2026-06-06T00:00:00.000Z'), now)).toBeNull()
    expect(billingFromCache(JSON.stringify(billing), now)).toBeNull()
    expect(billingFromCache('nope')).toBeNull()
    expect(billingFromCache(null)).toBeNull()
  })
})

describe('webhook status mapping', () => {
  const eventAt = '2026-06-01T00:00:00Z'

  it('maps a subscription onto status, period end, and trial end', () => {
    const patch = patchFromSubscription({
      id: 'sub_1',
      customer: 'cus_1',
      status: 'trialing',
      trial_end: 1781506800,
      items: { data: [{ current_period_end: 1781506800 }] },
      metadata: { orgId: 'org' },
    })
    expect(patch).toMatchObject({
      stripeCustomerId: 'cus_1',
      stripeSubscriptionId: 'sub_1',
      status: 'trialing',
      hadSubscription: true,
    })
    expect(patch.trialEnd).toBe(new Date(1781506800 * 1000).toISOString())
    expect(patch.currentPeriodEnd).toBe(patch.trialEnd)

    const fromTopLevel = patchFromSubscription({ id: 'sub_2', status: 'active', current_period_end: 1781506800, customer: { id: 'cus_2' } })
    expect(fromTopLevel.currentPeriodEnd).toBe(patch.trialEnd)
    expect(fromTopLevel.stripeCustomerId).toBe('cus_2')
  })

  it('marks the trial used once, and does not restart grace on a second past_due event', () => {
    const started = nextBilling(null, {
      ...patchFromSubscription({ id: 'sub_1', customer: 'cus_1', status: 'trialing', trial_end: 1781506800 }),
      eventAt,
    })
    expect(started.hadSubscription).toBe(true)
    expect(started.comped).toBe(false)
    expect(companyHasAccess(started)).toBe(true)

    const again = nextBilling(started, { status: 'trialing', eventAt: '2026-06-02T00:00:00Z' })
    expect(again).toMatchObject({ hadSubscription: true, stripeSubscriptionId: 'sub_1', pastDueSince: null })

    const failedAt = '2026-07-01T00:00:00Z'
    const pastDue = nextBilling(again, { status: 'past_due', eventAt: failedAt })
    expect(pastDue.pastDueSince).toBe(failedAt)
    const againFailed = nextBilling(pastDue, { status: 'past_due', eventAt: '2026-07-04T00:00:00Z' })
    expect(againFailed.pastDueSince).toBe(failedAt)

    const paid = nextBilling(againFailed, { status: 'active', eventAt: '2026-07-05T00:00:00Z' })
    expect(paid.pastDueSince).toBeNull()
    expect(paid.hadSubscription).toBe(true)
  })

  it('does not use up the trial on an unfinished checkout', () => {
    const incomplete = nextBilling(null, {
      status: 'incomplete',
      stripeSubscriptionId: 'sub_open',
      stripeCustomerId: 'cus_1',
      hadSubscription: true,
      eventAt,
    })
    expect(incomplete.hadSubscription).toBe(false)
    expect(shouldGrantTrial(incomplete, 14)).toBe(14)
  })

  it('keeps a comped company comped when a subscription event arrives', () => {
    const comped = row({ comped: true })
    const next = nextBilling(comped, { status: 'canceled', stripeSubscriptionId: 'sub_1', eventAt })
    expect(next.comped).toBe(true)
    expect(companyHasAccess(next)).toBe(true)
  })

  it('keeps the live subscription when two events share a second or arrive out of order', () => {
    const liveCanceled = { id: 'sub_1', customer: 'cus_1', status: 'canceled' as const, cancel_at_period_end: false }
    const pastDue = billingFromLiveSubscription(null, { id: 'sub_1', customer: 'cus_1', status: 'past_due' }, eventAt)
    const sameSecond = billingFromLiveSubscription(pastDue.billing, liveCanceled, eventAt)
    expect(sameSecond.billing.status).toBe('canceled')
    expect(companyHasAccess(sameSecond.billing)).toBe(false)

    const later = '2026-06-02T00:00:00Z'
    const older = '2026-05-01T00:00:00Z'
    const first = billingFromLiveSubscription(null, liveCanceled, later)
    const outOfOrder = billingFromLiveSubscription(first.billing, liveCanceled, older)
    expect(outOfOrder.billing.status).toBe('canceled')
    expect(outOfOrder.billing.cancelAtPeriodEnd).toBe(false)
    expect(eventStamp(1780272000)).toBe('2026-06-01T00:00:00Z')
  })

  it('maps subscription payment failures and leaves one-time invoice failures alone', () => {
    expect(paymentFailedNextStatus('active')).toBe('past_due')
    expect(paymentFailedNextStatus('trialing')).toBe('past_due')
    expect(paymentFailedNextStatus(null)).toBe('past_due')
    expect(paymentFailedNextStatus('canceled')).toBeNull()
    expect(paymentFailedNextStatus('unpaid')).toBeNull()
    expect(paymentFailedNextStatus('incomplete_expired')).toBeNull()

    expect(patchFromPaymentFailed({ customer: 'cus_1' }, 'active')).toBeNull()
    expect(patchFromPaymentFailed({ subscription: 'sub_1' }, 'active')).toEqual({ status: 'past_due' })
    expect(patchFromPaymentFailed({ parent: { subscription_details: { subscription: 'sub_1' } } }, 'canceled')).toBeNull()
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: { id: 'sub_9' } } } })).toBe('sub_9')
  })

  it('does not treat an invoice card payment as a company subscription', () => {
    expect(isCompanySubscriptionCheckout({ mode: 'payment', metadata: { invoiceId: 'inv_1', orgId: 'org' } })).toBe(false)
    expect(isCompanySubscriptionCheckout({ mode: 'subscription', metadata: { invoiceId: 'inv_1' } })).toBe(false)
    expect(isCompanySubscriptionCheckout({ mode: 'subscription', metadata: { orgId: 'org', kind: 'company_subscription' } })).toBe(true)
    expect(isCompanySubscriptionCheckout({ mode: 'payment', metadata: { kind: 'company_subscription' } })).toBe(false)
  })
})

it('grants access until the exact comp trial deadline without another checkout trial', () => {
  const deadline = Date.now() + 86400000
  const billing = row({ status: 'canceled', hadSubscription: true, compTrialEnd: new Date(deadline).toISOString() })
  expect(billingStatusLabel(billing)).toBe('Free trial')
  expect(companyHasAccess(billing, deadline - 1)).toBe(true)
  expect(companyHasAccess(billing, deadline)).toBe(false)
  expect(shouldGrantTrial(row({ compTrialEnd: billing.compTrialEnd }), 14)).toBeNull()
  expect(companyHasAccess({ ...billing, status: 'active' }, deadline)).toBe(true)
})
