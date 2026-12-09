import type Stripe from 'stripe'
import type { H3Event } from 'h3'
import {
  formatRecurringPrice,
  needsNewSubscription,
  shouldGrantTrial,
  trialDaysFromEnv,
  type CompanyBilling,
} from '../../app/utils/billingAccess'
import { qaSandboxChargeRefusal, stripe, stripeEnabled, stripeKey } from './stripe'
import { adminClient, caller, isUuid, type Role } from './team'
import { appOrigin, getOrg } from './quotes'
import { isEmail } from './email'
import {
  eventStamp,
  idOf,
  invoiceSubscriptionId,
  isCompanySubscriptionCheckout,
  isStaleBillingEvent,
  nextBilling,
  patchFromPaymentFailed,
  patchFromSubscription,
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
  comped: boolean
  had_subscription: boolean
  status_event_at: string | null
  checkout_session_id: string | null
}

export function billingFromDb(row: BillingDb | null): CompanyBilling | null {
  if (!row) return null
  return {
    comped: row.comped,
    status: row.status,
    currentPeriodEnd: row.current_period_end,
    trialEnd: row.trial_end,
    pastDueSince: row.past_due_since,
    hadSubscription: row.had_subscription,
    stripeCustomerId: row.stripe_customer_id,
    stripeSubscriptionId: row.stripe_subscription_id,
  }
}

const BILLING_COLUMNS = 'org_id, stripe_customer_id, stripe_subscription_id, status, current_period_end, trial_end, past_due_since, comped, had_subscription, status_event_at, checkout_session_id'

export async function loadBilling(orgId: string): Promise<BillingDb | null> {
  const { data, error } = await adminClient().from('company_billing').select(BILLING_COLUMNS).eq('org_id', orgId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read billing' })
  return data as BillingDb | null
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

export async function startCompanyCheckout(event: H3Event, orgId: string): Promise<string> {
  const { user } = await requireBillingManager(event, orgId)
  const org = await getOrg(orgId)
  assertSubscriptionReady(org.qaSandbox)
  const row = await loadBilling(orgId)
  const billing = billingFromDb(row)
  if (billing?.comped) throw createError({ statusCode: 409, statusMessage: 'This company is already covered.' })
  if (billing && !needsNewSubscription(billing)) {
    throw createError({ statusCode: 409, statusMessage: 'This company already has a subscription. Use Manage billing to change or cancel it.' })
  }

  const s = stripe()
  if (row?.checkout_session_id) {
    try {
      const prev = await s.checkout.sessions.retrieve(row.checkout_session_id)
      if (prev.status === 'open' && prev.url && prev.mode === 'subscription') return prev.url
    } catch {
      // The previous session is gone. Start a new one.
    }
  }

  const trial = shouldGrantTrial(billing, stripeTrialDays())
  const origin = appOrigin(event)
  const customerId = billing?.stripeCustomerId || null
  const email = isEmail(user.email) ? user.email : undefined
  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: stripePriceId(), quantity: 1 }],
    // Always collect a card, including during the trial, so the plan can
    // start on its own when the trial ends.
    payment_method_collection: 'always',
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
    idempotencyKey: `company-sub:${orgId}:${row?.checkout_session_id ?? 'none'}:${trial ?? 0}`,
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

export async function startBillingPortal(event: H3Event, orgId: string): Promise<string> {
  await requireBillingManager(event, orgId)
  const org = await getOrg(orgId)
  if (!stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Subscriptions aren’t set up yet.' })
  if (qaSandboxChargeRefusal(org.qaSandbox, stripeKey())) {
    throw createError({ statusCode: 403, statusMessage: 'This QA company can’t open live billing management.' })
  }
  const row = await loadBilling(orgId)
  const customerId = row?.stripe_customer_id
  if (!customerId) throw createError({ statusCode: 409, statusMessage: 'Subscribe first, then you can manage or cancel.' })
  try {
    const portal = await stripe().billingPortal.sessions.create({
      customer: customerId,
      return_url: `${appOrigin(event)}/settings`,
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

async function applyPatch(orgId: string, eventAt: string, patch: Omit<BillingPatch, 'eventAt'>): Promise<string> {
  const existing = await loadBilling(orgId)
  if (isStaleBillingEvent(existing?.status_event_at, eventAt)) return 'stale'
  const next = nextBilling(billingFromDb(existing), { ...patch, eventAt })
  const row = {
    org_id: orgId,
    stripe_customer_id: next.stripeCustomerId,
    stripe_subscription_id: next.stripeSubscriptionId,
    status: next.status,
    current_period_end: next.currentPeriodEnd,
    trial_end: next.trialEnd,
    past_due_since: next.pastDueSince,
    comped: existing?.comped ?? false,
    had_subscription: next.hadSubscription,
    status_event_at: eventAt,
    checkout_session_id: existing?.checkout_session_id ?? null,
  }
  const db = adminClient()
  if (!existing) {
    const { error } = await db.from('company_billing').insert(row)
    if (error?.code === '23505') return applyPatch(orgId, eventAt, patch)
    if (error) {
      console.error('[billing] insert failed', orgId, error.message)
      throw createError({ statusCode: 500, statusMessage: 'Could not update billing' })
    }
    return 'updated'
  }
  const { data, error } = await db.from('company_billing').update(row).eq('org_id', orgId)
    .or(`status_event_at.is.null,status_event_at.lt."${eventAt}"`)
    .select('org_id')
  if (error) {
    console.error('[billing] update failed', orgId, error.message)
    throw createError({ statusCode: 500, statusMessage: 'Could not update billing' })
  }
  if (!data?.length) return 'stale'
  return 'updated'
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
      let sub: SubscriptionLike
      try {
        sub = asSubscription(await stripe().subscriptions.retrieve(subId))
      } catch (e) {
        console.error('[billing] could not read subscription', subId, (e as Error).message)
        throw createError({ statusCode: 500, statusMessage: 'Could not update billing' })
      }
      sub.metadata = { ...sub.metadata, orgId }
      return applyPatch(orgId, eventStamp(evt.created), patchFromSubscription(sub))
    })
  }

  if (evt.type === 'customer.subscription.created' || evt.type === 'customer.subscription.updated' || evt.type === 'customer.subscription.deleted') {
    const sub = asSubscription(evt.data.object as Stripe.Subscription)
    const orgId = await resolveOrgId(sub.metadata?.orgId, sub.id ?? null, idOf(sub.customer))
    if (!orgId) return { received: true, outcome: 'ignored' }
    return settle(evt, orgId, () => applyPatch(orgId, eventStamp(evt.created), patchFromSubscription(sub)))
  }

  if (evt.type === 'invoice.payment_failed') {
    const invoice = asInvoice(evt.data.object as Stripe.Invoice)
    const subId = invoiceSubscriptionId(invoice)
    if (!subId) return null
    const customerId = idOf(invoice.customer)
    const orgId = await resolveOrgId(null, subId, customerId)
    if (!orgId) return { received: true, outcome: 'ignored' }
    return settle(evt, orgId, async () => {
      const existing = await loadBilling(orgId)
      const patch = patchFromPaymentFailed(invoice, existing?.status ?? null)
      if (!patch) return 'unchanged'
      return applyPatch(orgId, eventStamp(evt.created), patch)
    })
  }

  return null
}
