import process from 'node:process'
import type Stripe from 'stripe'
import { verifyStripeWebhookEvent } from '../../utils/billingSignature'
import { handleCheckoutCompleted, handleTerminalPaymentSucceeded } from '../../utils/stripeWebhook'
import { notifyPayment } from '../../utils/stripeNotify'

// Stripe → us. The only place an invoice becomes paid by card, and the only
// place a company subscription changes status.
//
// Invoice payments act on checkout.session.completed (mode "payment", with
// payment_status "paid"). The customer's return to the pay page proves
// nothing. Company subscriptions act on checkout.session.completed (mode
// "subscription"), customer.subscription.created/updated/deleted, and
// invoice.payment_failed. invoice.paid only drives the first-payment alert.
//
// Safe to receive twice: billing uses event IDs and owner alerts use per-company claims.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  let evt: Stripe.Event
  try {
    evt = verifyStripeWebhookEvent(raw, signature, secret, stripeKey())
  } catch {
    // Not from Stripe (or a different endpoint's secret).
    throw createError({ statusCode: 400, statusMessage: 'Bad signature' })
  }

  const billing = await dispatchCompanyBillingEvent(evt)
  if (billing) return billing

  if (evt.type === 'payment_intent.succeeded') {
    return handleTerminalPaymentSucceeded(evt, 'platform', { db: adminClient(), notify: notifyPayment })
  }
  if (evt.type !== 'checkout.session.completed') return { received: true, ignored: evt.type }
  // Platform-account events only. A completed session is recorded only for the
  // legacy company (stripe_use_platform_account); every other company's card
  // payments arrive on /api/stripe/connect/webhook. Subscription events (#239)
  // are handled above by dispatchCompanyBillingEvent.
  return handleCheckoutCompleted(evt, 'platform', { db: adminClient(), notify: notifyPayment })
})
