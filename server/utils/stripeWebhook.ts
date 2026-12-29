import type Stripe from 'stripe'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createError } from 'h3'
import { accountColumns, clearedColumns } from './stripeConnect'
import { keyLivemode } from './stripe'
import { missingDbColumn } from './invoicePaySelect'

// Shared processing for the two Stripe webhook endpoints:
//   POST /api/stripe/webhook          platform-account events (legacy True Safe, #239 subscriptions)
//   POST /api/stripe/connect/webhook  events on connected accounts (carry evt.account)
// This is the ONLY place an invoice becomes paid by card.

export type Source = 'platform' | 'connect'
export interface Deps {
  db: Pick<SupabaseClient, 'from' | 'rpc'>
  notify: (orgId: string, invoiceId: string, outcome: string, session: Stripe.Checkout.Session, pi: string | null) => Promise<void>
}
export type Result = { received: true, ignored?: string, outcome?: string }

const TERMINAL_ENTRY = 'terminal'

const isUuidLike = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
const fail = (statusCode: number, statusMessage: string) => createError({ statusCode, statusMessage })

/** checkout.session.completed from either endpoint. Never throws except on DB errors (Stripe retries those). */
export async function handleCheckoutCompleted(evt: Stripe.Event, source: Source, deps: Deps): Promise<Result> {
  const session = evt.data.object as Stripe.Checkout.Session
  const orgId = session.metadata?.orgId
  const invoiceId = session.metadata?.invoiceId
  if (!isUuidLike(orgId) || !invoiceId) {
    console.warn('[stripe] completed session without our metadata', session.id)
    return { received: true, ignored: 'not ours' }
  }
  // Cards are paid by now. A delayed method (bank debit) would be "unpaid"
  // here; v1 doesn't record those.
  if (session.payment_status !== 'paid') {
    console.warn('[stripe] session completed but not paid yet', session.id, session.payment_status)
    return { received: true, ignored: `payment_status ${session.payment_status}` }
  }

  const { data: org, error: orgErr } = await deps.db.from('organizations')
    .select('stripe_account_id, stripe_use_platform_account').eq('id', orgId).maybeSingle()
  if (orgErr) throw fail(500, 'Could not check company')
  if (!org) {
    console.warn('[stripe] completed session for an unknown company', session.id)
    return { received: true, ignored: 'unknown org' }
  }

  if (source === 'platform') {
    // Platform events never name an account, and only the legacy company may be paid this way.
    if (evt.account || org.stripe_use_platform_account !== true) {
      console.warn('[stripe] platform-account payment for a company that is not on the platform account; ignored', session.id, orgId)
      return { received: true, ignored: 'org not on platform account' }
    }
  } else {
    // Direct charge: the event must name exactly this company's connected account.
    if (!evt.account || !org.stripe_account_id || evt.account !== org.stripe_account_id) {
      console.warn('[stripe] connect payment account mismatch; ignored', session.id, orgId, evt.account ?? 'no-account')
      return { received: true, ignored: 'account mismatch' }
    }
  }
  // Both routes: usd, and exactly the amount checkout asked for.
  if (String(session.currency).toLowerCase() !== 'usd' || String(session.amount_total) !== String(session.metadata?.amount)) {
    console.warn('[stripe] payment amount/currency mismatch; ignored', session.id)
    return { received: true, ignored: 'amount mismatch' }
  }

  const pi = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id ?? null
  const { data: outcome, error } = await deps.db.rpc('record_stripe_payment', {
    p_event_id: evt.id,
    p_event_type: evt.type,
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount: (session.amount_total ?? 0) / 100,
    p_paid_at: new Date(evt.created * 1000).toISOString(),
    p_session_id: session.id,
    p_payment_intent: pi,
  })
  // A database error must make Stripe retry, so it's a 500.
  if (error) {
    console.error('[stripe] could not record payment', session.id, error.message)
    throw fail(500, 'Could not record payment')
  }
  console.info('[stripe]', outcome, { invoiceId, session: session.id, event: evt.id })
  if (outcome === 'paid' || outcome === 'partial' || outcome === 'duplicate') await deps.notify(orgId, invoiceId, outcome, session, pi)
  return { received: true, outcome }
}

/** payment_intent.succeeded for Tap to Pay (card_present). Checkout payments stay on checkout.session.completed. */
export async function handleTerminalPaymentSucceeded(evt: Stripe.Event, source: Source, deps: Deps): Promise<Result> {
  const pi = evt.data.object as Stripe.PaymentIntent
  if (pi.metadata?.entry !== TERMINAL_ENTRY) return { received: true, ignored: 'not terminal' }
  const orgId = pi.metadata?.orgId
  const invoiceId = pi.metadata?.invoiceId
  if (!isUuidLike(orgId) || !invoiceId) {
    console.warn('[stripe] terminal payment without our metadata', pi.id)
    return { received: true, ignored: 'not ours' }
  }
  if (pi.status !== 'succeeded') return { received: true, ignored: `status ${pi.status}` }

  const { data: org, error: orgErr } = await deps.db.from('organizations')
    .select('stripe_account_id, stripe_use_platform_account').eq('id', orgId).maybeSingle()
  if (orgErr) throw fail(500, 'Could not check company')
  if (!org) {
    console.warn('[stripe] terminal payment for an unknown company', pi.id)
    return { received: true, ignored: 'unknown org' }
  }

  if (source === 'platform') {
    if (evt.account || org.stripe_use_platform_account !== true) {
      console.warn('[stripe] platform terminal payment for a company that is not on the platform account; ignored', pi.id, orgId)
      return { received: true, ignored: 'org not on platform account' }
    }
  } else if (!evt.account || !org.stripe_account_id || evt.account !== org.stripe_account_id) {
    console.warn('[stripe] connect terminal payment account mismatch; ignored', pi.id, orgId, evt.account ?? 'no-account')
    return { received: true, ignored: 'account mismatch' }
  }
  if (String(pi.currency).toLowerCase() !== 'usd' || String(pi.amount) !== String(pi.metadata?.amount)) {
    console.warn('[stripe] terminal payment amount/currency mismatch; ignored', pi.id)
    return { received: true, ignored: 'amount mismatch' }
  }

  const { data: outcome, error } = await deps.db.rpc('record_stripe_payment', {
    p_event_id: evt.id,
    p_event_type: evt.type,
    p_org: orgId,
    p_invoice: invoiceId,
    p_amount: (pi.amount ?? 0) / 100,
    p_paid_at: new Date(evt.created * 1000).toISOString(),
    p_session_id: pi.id,
    p_payment_intent: pi.id,
  })
  if (error) {
    console.error('[stripe] could not record terminal payment', pi.id, error.message)
    throw fail(500, 'Could not record payment')
  }
  console.info('[stripe]', outcome, { invoiceId, paymentIntent: pi.id, event: evt.id })
  if (outcome === 'paid' || outcome === 'partial' || outcome === 'duplicate') {
    await deps.notify(orgId, invoiceId, outcome, { id: pi.id, amount_total: pi.amount } as Stripe.Checkout.Session, pi.id)
  }
  return { received: true, outcome }
}

/** Events that only the Connect endpoint handles. */
export async function handleConnectEvent(evt: Stripe.Event, deps: Deps): Promise<Result> {
  // Connect endpoints receive live and test events. Only the mode of our own key counts,
  // so a test-mode event can never record a payment or overwrite live account flags.
  if (evt.livemode !== keyLivemode()) return { received: true, ignored: 'mode mismatch' }
  if (evt.type === 'checkout.session.completed') return handleCheckoutCompleted(evt, 'connect', deps)
  if (evt.type === 'payment_intent.succeeded') return handleTerminalPaymentSucceeded(evt, 'connect', deps)
  if (evt.type !== 'account.updated' && evt.type !== 'account.application.deauthorized') return { received: true, ignored: evt.type }

  // Find the company by the account the event names, never by metadata.
  if (!evt.account) return { received: true, ignored: 'no account' }
  const { data: org, error } = await deps.db.from('organizations').select('id').eq('stripe_account_id', evt.account).maybeSingle()
  if (error) throw fail(500, 'Could not look up company')
  if (!org) {
    console.warn('[stripe] connect event for an unknown account', evt.type, evt.account)
    return { received: true, ignored: 'unknown account' }
  }
  const patch = evt.type === 'account.updated'
    ? accountColumns(evt.data.object as Stripe.Account)
    : clearedColumns
  const { error: upErr } = await deps.db.from('organizations').update(patch).eq('id', org.id)
  if (upErr && patch === clearedColumns && missingDbColumn(upErr, 'stripe_terminal_location_id')) {
    const { stripe_terminal_location_id: _ignored, ...rest } = clearedColumns
    const { error: retryErr } = await deps.db.from('organizations').update(rest).eq('id', org.id)
    if (retryErr) throw fail(500, 'Could not update company')
    return { received: true, outcome: 'deauthorized' }
  }
  if (upErr) throw fail(500, 'Could not update company')
  return { received: true, outcome: evt.type === 'account.updated' ? 'synced' : 'deauthorized' }
}

/** Verify a webhook signature and parse the event, or a 400. */
export function verifiedEvent(client: Stripe, raw: string | Buffer, signature: string, secret: string): Stripe.Event {
  try {
    return client.webhooks.constructEvent(raw, signature, secret)
  } catch {
    // Not from Stripe (or a different endpoint's secret).
    throw fail(400, 'Bad signature')
  }
}
