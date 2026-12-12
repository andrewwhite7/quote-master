import process from 'node:process'
import type Stripe from 'stripe'

// Stripe → us, PLATFORM account events. With Connect, card payments are direct
// charges on each company's own account and arrive at /api/stripe/connect/webhook.
// This endpoint still takes checkout.session.completed for the one legacy
// company that charges through the platform account (stripe_use_platform_account),
// and stays open for platform-level events (subscriptions, #239).
//
// Acts on checkout.session.completed (with payment_status "paid") and nothing
// else. The customer's return to the pay page proves nothing; this does.
//
// Safe to receive twice: record_stripe_payment() remembers every event id and
// never records a second payment for the same invoice.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  let evt: Stripe.Event
  try {
    evt = stripe().webhooks.constructEvent(raw, signature, secret)
  } catch {
    // Not from Stripe (or a different endpoint's secret).
    throw createError({ statusCode: 400, statusMessage: 'Bad signature' })
  }

  if (evt.type !== 'checkout.session.completed') return { received: true, ignored: evt.type }
  return handleCheckoutCompleted(evt, 'platform', realWebhookDeps())
})
