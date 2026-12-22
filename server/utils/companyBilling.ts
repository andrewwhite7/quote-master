import { notifyOwnerPayment } from './ownerPayment'
import { readBillingRow } from '../../app/utils/readBillingRow'
import type Stripe from 'stripe'
import type { H3Event } from 'h3'
import {
  checkoutBlockedStatus,
  checkoutIdempotencyKey,
  checkoutNextStep,
  formatRecurringPrice,
  shouldGrantTrial,
  trialDaysFromEnv,
  type CompanyBilling,
} from '../../app/utils/billingAccess'
import { qaSandboxChargeRefusal, stripe, stripeEnabled, stripeKey } from './stripe'
import { adminClient, caller, isUuid, type Role } from './team'
import { appOrigin, getOrg } from './quotes'
import { isEmail } from './email'
import {
  billingFromLiveSubscription,
  eventStamp,
  idOf,
  unixIso,
  invoiceSubscriptionId,
  isCompanySubscriptionCheckout,
  nextBilling,
  type BillingPatch,
  type InvoiceLike,
  type SubscriptionLike,
} from './billingMap'

interface BillingDb {
  org_id: string
  stripe_customer_id: string | null
  stripe_subscription_id: string | null
  status: string | null
  current_period_end: string | null
  trial_end: string | null
  past_due_since: string | null
  cancel_at_period_end: boolean
  comp_trial_end?: string | null
  comped: boolean
  had_subscription: boolean
  status_event_at: string | null
  checkout_session_id: string | null
}

export function billingFromDb(row: BillingDb | null): CompanyBilling | null {
  if (!row) return null
  return {
    compTrialEnd: row.comp_trial_end,
    comped: row.comped,
    status: row.status,
    currentPeriodEnd: row.current_period_end,
    trialEnd: row.trial_end,
    pastDueSince: row.past_due_since,
    hadSubscription: row.had_subscription,
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
  }
}

const BILLING_COLUMNS = 'org_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, trial_end, past_due_since, cancel_at_period_end, comped, had_subscription, status_event_at, checkout_session_id'

export async function loadBilling(orgId: string): Promise<BillingDb | null> {
  const { data, error } = await readBillingRow<BillingDb>(adminClient(), orgId, BILLING_COLUMNS)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read billing' })
  return data
}

export async function requireBillingManager(event: H3Event, orgId: string): Promise<{ user: { id: string, email?: string }, role: Role }> {
  const c = await caller(event, orgId)
  if (c.role !== 'owner' && c.role !== 'admin') {
    throw createError({ statusCode: 403, statusMessage: 'Only an owner or admin can manage billing' })
  }
  return c
}

export function stripePriceId(): string {
  return process.env.STRIPE_PRICE_ID?.trim() || ''
}

export function stripeTrialDays(): number {
  return trialDaysFromEnv(process.env.STRIPE_TRIAL_DAYS)
}

function assertSubscriptionReady(qaSandbox: boolean) {
  if (!stripeEnabled() || !/^price_/.test(stripePriceId())) {
    throw createError({ statusCode: 503, statusMessage: 'Subscriptions aren’t set up yet.' })
  }
  if (qaSandboxChargeRefusal(qaSandbox, stripeKey())) {
    throw createError({ statusCode: 403, statusMessage: 'This QA company can’t start a live subscription.' })
  }
}

export async function startCompanyCheckout(event: H3Event, orgId: string, code?: string): Promise<string> {
  const { user } = await requireBillingManager(event, orgId)
  const org = await getOrg(orgId)
  assertSubscriptionReady(org.qaSandbox)
  const row = await loadBilling(orgId)
  const billing = billingFromDb(row)
  const step = checkoutNextStep(billing)
  if (step === 'covered') throw createError({ statusCode: 409, statusMessage: 'This company is already covered.' })
  // A locked company still has a subscription to fix. Open the portal
  // instead of refusing Checkout and leaving them on the paywall.
  const blocked = checkoutBlockedStatus(billing)
  // incomplete still has a subscription. Send them to the portal, not a second Checkout.
  if (code && (step === 'portal' || blocked === 'incomplete')) {
    throw createError({ statusCode: 409, statusMessage: 'Manage your existing subscription first.' })
  }
  if (step === 'portal' || blocked === 'incomplete') return startBillingPortal(event, orgId, '/billing')
  if (step === 'current' || blocked === 'active' || blocked === 'trialing') {
    throw createError({ statusCode: 409, statusMessage: 'This company already has a subscription. Use Manage billing to change it.' })
  }

  const s = stripe()
  // Only Stripe can consume a promotion atomically and enforce its duration.
  // Never turn a one-invoice discount into permanent company access.
  let promotionId: string | null = null
  if (code) {
    const promotions = await s.promotionCodes.list({ code, active: true }).catch(() => {
      throw createError({ statusCode: 502, statusMessage: 'Could not check code. Try again later.' })
    })
    const match = promotions.data.find(p => p.active && p.max_redemptions === 1 && p.times_redeemed === 0
      && (!p.expires_at || p.expires_at * 1000 > Date.now())
      && !p.customer_account && (!p.customer || idOf(p.customer) === billing?.stripeCustomerId))
    if (!match) throw createError({ statusCode: 400, statusMessage: 'This code is invalid, expired or already used.' })
    promotionId = match.id
  }

  if (row?.checkout_session_id) {
    const prev = await s.checkout.sessions.retrieve(row.checkout_session_id).catch((error) => {
      if (error.code === 'resource_missing') return null
      throw createError({ statusCode: 502, statusMessage: 'Could not check subscription. Try again later.' })
    })
    if (prev?.status === 'open' && prev.mode === 'subscription') {
      if (prev.url && idOf(prev.discounts?.[0]?.promotion_code) === promotionId) return prev.url
      // Switching offers must not leave two payable sessions open.
      await s.checkout.sessions.expire(prev.id)
    }
  }

  const trial = promotionId ? null : shouldGrantTrial(billing, stripeTrialDays())
  const origin = appOrigin(event)
  const customerId = billing?.stripeCustomerId || null
  const email = isEmail(user.email) ? user.email : undefined
  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: stripePriceId(), quantity: 1 }],
    payment_method_collection: promotionId ? 'if_required' : 'always',
    ...(promotionId ? { discounts: [{ promotion_code: promotionId }] } : {}),
    client_reference_id: orgId,
    ...(customerId ? { customer: customerId } : email ? { customer_email: email } : {}),
    metadata: { orgId, kind: 'company_subscription' },
    subscription_data: {
      metadata: { orgId, kind: 'company_subscription' },
      ...(trial != null ? { trial_period_days: trial } : {}),
    },
    success_url: `${origin}/billing?subscribed=1`,
    cancel_url: `${origin}/billing`,
  }, {
    idempotencyKey: checkoutIdempotencyKey(orgId, row?.checkout_session_id ?? null),
  }).catch((e: unknown) => {
    console.error('[billing] checkout failed', (e as Error).message)
    throw createError({ statusCode: 502, statusMessage: 'Couldn’t start the subscription. Try again in a moment.' })
  })

  if (!session.url) throw createError({ statusCode: 502, statusMessage: 'Couldn’t start the subscription. Try again in a moment.' })
  const db = adminClient()
  const saved = row
    ? await db.from('company_billing').update({ checkout_session_id: session.id }).eq('org_id', orgId)
    : await db.from('company_billing').insert({ org_id: orgId, checkout_session_id: session.id })
  if (saved.error) console.error('[billing] could not store checkout session', orgId, saved.error.message)
  return session.url
}

export async function startBillingPortal(event: H3Event, orgId: string, returnPath: '/billing' | '/settings' = '/settings'): Promise<string> {
  await requireBillingManager(event, orgId)
  const org = await getOrg(orgId)
  if (!stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Subscriptions aren’t set up yet.' })
  if (qaSandboxChargeRefusal(org.qaSandbox, stripeKey())) {
    throw createError({ statusCode: 403, statusMessage: 'This QA company can’t open live billing management.' })
  }
  const row = await loadBilling(orgId)
  let customerId = row?.stripe_customer_id ?? null
  if (!customerId && row?.stripe_subscription_id) {
    const live = await readLiveSubscription(row.stripe_subscription_id)
    if (live && live !== 'gone') {
      customerId = idOf(live.customer)
      if (customerId) await adminClient().from('company_billing').update({ stripe_customer_id: customerId }).eq('org_id', orgId)
    }
  }
  if (!customerId) {
    // A locked company must not get "subscribe first" with no other button.
    const locked = checkoutNextStep(billingFromDb(row)) === 'portal'
    throw createError({
      statusCode: locked ? 502 : 409,
      statusMessage: locked ? 'Couldn’t open billing management. Try again in a moment.' : 'Subscribe first, then you can manage or cancel.',
    })
  }
  try {
    const portal = await stripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${appOrigin(event)}${returnPath}`,
    })
    if (!portal.url) throw new Error('no portal url')
    return portal.url
  } catch (e) {
    console.error('[billing] portal failed', (e as Error).message)
    throw createError({ statusCode: 502, statusMessage: 'Couldn’t open billing management. Try again in a moment.' })
  }
}

export async function companyPlanSummary(event: H3Event, orgId: string): Promise<{ priceLabel: string | null, trialDays: number }> {
  await caller(event, orgId)
  const trialDays = stripeTrialDays()
  if (!stripeEnabled() || !/^price_/.test(stripePriceId())) return { priceLabel: null, trialDays }
  try {
    const price = await stripe().prices.retrieve(stripePriceId())
    return {
      priceLabel: formatRecurringPrice(price.unit_amount, price.currency, price.recurring?.interval ?? null, price.recurring?.interval_count ?? null),
      trialDays,
    }
  } catch (e) {
    console.error('[billing] price lookup failed', (e as Error).message)
    return { priceLabel: null, trialDays }
  }
}

async function orgExists(orgId: string): Promise<boolean> {
  const { data, error } = await adminClient().from('organizations').select('id').eq('id', orgId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read billing' })
  return !!data
}

async function orgByStripeId(column: 'stripe_subscription_id' | 'stripe_customer_id', value: string): Promise<string | null> {
  const { data, error } = await adminClient().from('company_billing').select('org_id').eq(column, value).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read billing' })
  return (data?.org_id as string | undefined) ?? null
}

async function resolveOrgId(metaOrg: string | null | undefined, subscriptionId: string | null, customerId: string | null): Promise<string | null> {
  if (isUuid(metaOrg) && await orgExists(metaOrg)) return metaOrg
  if (subscriptionId) {
    const bySub = await orgByStripeId('stripe_subscription_id', subscriptionId)
    if (bySub) return bySub
  }
  if (customerId) return orgByStripeId('stripe_customer_id', customerId)
  return null
}

/**
 * Record the event id first so a retry is a no-op. If the write fails, the
 * id is removed so Stripe's retry can try again.
 */
async function settle(evt: Stripe.Event, orgId: string | null, work: () => Promise<string>): Promise<{ received: true, outcome: string }> {
  const db = adminClient()
  const { error } = await db.from('stripe_events').insert({
    id: evt.id, type: evt.type, org_id: orgId, outcome: 'pending',
  })
  if (error?.code === '23505') return { received: true, outcome: 'replay' }
  if (error) {
    console.error('[billing] could not record event', evt.id, error.message)
    throw createError({ statusCode: 500, statusMessage: 'Could not record the billing event' })
  }
  try {
    const outcome = await work()
    await db.from('stripe_events').update({ outcome, org_id: orgId }).eq('id', evt.id)
    return { received: true, outcome }
  } catch (e) {
    await db.from('stripe_events').delete().eq('id', evt.id)
    throw e
  }
}

/** Live subscription, or 'gone' when Stripe no longer has it. Other errors retry. */
async function readLiveSubscription(id: string): Promise<SubscriptionLike | 'gone'> {
  try {
    return asSubscription(await stripe().subscriptions.retrieve(id))
  } catch (e) {
    const err = e as { code?: string, statusCode?: number }
    if (err.code === 'resource_missing' || err.statusCode === 404) return 'gone'
    console.error('[billing] could not read subscription', id, (e as Error).message)
    throw createError({ statusCode: 500, statusMessage: 'Could not update billing' })
  }
}

async function applyPatch(orgId: string, eventAt: string, patch: Omit<BillingPatch, 'eventAt'>): Promise<string> {
  const existing = await loadBilling(orgId)
  const next = nextBilling(billingFromDb(existing), { ...patch, eventAt })
  // apply_company_billing writes every time. It does not compare event time,
  // so a second event in the same second is stored.
  const { data, error } = await adminClient().rpc('apply_company_billing', {
    p_org: orgId,
    p_customer: next.stripeCustomerId,
    p_subscription: next.stripeSubscriptionId,
    p_status: next.status,
    p_period_end: next.currentPeriodEnd,
    p_trial_end: next.trialEnd,
    p_past_due_since: next.pastDueSince,
    p_had_subscription: next.hadSubscription,
    p_event_at: eventAt,
    p_cancel_at_period_end: next.cancelAtPeriodEnd,
    p_subscription_created: patch.subscriptionCreated ?? null,
  })
  if (error) {
    console.error('[billing] update failed', orgId, error.message)
    throw createError({ statusCode: 500, statusMessage: 'Could not update billing' })
  }
  if (data === 'skipped') {
    console.info('[billing] skipped event for a different subscription', { orgId, incoming: patch.stripeSubscriptionId, stored: existing?.stripe_subscription_id ?? null })
    return 'skipped'
  }
  return 'updated'
}

async function applyLiveSubscription(orgId: string, eventAt: string, subId: string, createdAt: string | null = null): Promise<string> {
  const live = await readLiveSubscription(subId)
  const existing = billingFromDb(await loadBilling(orgId))
  const { patch } = billingFromLiveSubscription(existing, live === 'gone' ? null : live, eventAt)
  if (live === 'gone') {
    // The subscription that disappeared, not whichever one the company has now.
    patch.stripeSubscriptionId = subId
    patch.subscriptionCreated = createdAt
    patch.status = 'canceled'
  }
  return applyPatch(orgId, eventAt, patch)
}

function asSubscription(obj: Stripe.Subscription): SubscriptionLike {
  return obj as unknown as SubscriptionLike
}

function asInvoice(obj: Stripe.Invoice): InvoiceLike & { customer?: InvoiceLike['customer'] } {
  return obj as unknown as InvoiceLike
}

/**
 * Subscription events and subscription Checkout completions. Invoice card
 * payments return null so the existing payment handler still runs.
 * Returns a response body when this event belongs to company billing.
 */
export async function dispatchCompanyBillingEvent(evt: Stripe.Event): Promise<{ received: true, outcome: string } | null> {
  if (evt.type === 'checkout.session.completed') {
    const session = evt.data.object as Stripe.Checkout.Session
    if (!isCompanySubscriptionCheckout(session)) return null
    const orgId = isUuid(session.metadata?.orgId) ? session.metadata.orgId : null
    return settle(evt, orgId, async () => {
      if (!orgId || !await orgExists(orgId)) return 'ignored'
      const subId = idOf(session.subscription)
      if (!subId) return 'ignored'
      return applyLiveSubscription(orgId, eventStamp(evt.created), subId)
    })
  }

  if (evt.type === 'customer.subscription.created' || evt.type === 'customer.subscription.updated' || evt.type === 'customer.subscription.deleted') {
    const sub = asSubscription(evt.data.object as Stripe.Subscription)
    const orgId = await resolveOrgId(sub.metadata?.orgId, sub.id ?? null, idOf(sub.customer))
    if (!orgId || !sub.id) return { received: true, outcome: 'ignored' }
    const subId = sub.id
    const createdAt = unixIso(sub.created)
    // The event body is not the source of truth. Re-read the subscription so
    // two events in one second, or an older one arriving last, store the same live state.
    return settle(evt, orgId, () => applyLiveSubscription(orgId, eventStamp(evt.created), subId, createdAt))
  }

  if (evt.type === 'invoice.paid') {
    // Per-company channel claims cover both Stripe retries and distinct event IDs.
    return { received: true, outcome: await notifyOwnerPayment(evt) }
  }

  if (evt.type === 'invoice.payment_failed') {
    const invoice = asInvoice(evt.data.object as Stripe.Invoice)
    const subId = invoiceSubscriptionId(invoice)
    if (!subId) return null
    const customerId = idOf(invoice.customer)
    const orgId = await resolveOrgId(null, subId, customerId)
    if (!orgId) return { received: true, outcome: 'ignored' }
    return settle(evt, orgId, () => applyLiveSubscription(orgId, eventStamp(evt.created), subId))
  }

  return null
}
