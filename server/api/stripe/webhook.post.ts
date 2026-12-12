import process from 'node:process'
import type Stripe from 'stripe'
import { handleCheckoutCompleted, verifiedEvent } from '../../utils/stripeWebhook'
import { notifyPayment } from '../../utils/stripeNotify'

// Stripe → us. The ONLY place an invoice becomes paid by card.
//
// Acts on checkout.session.completed (with payment_status "paid") and nothing
// else. The customer's return to the pay page proves nothing (they can close
// the tab, or open the success URL by hand); this does.
//
// Safe to receive twice: record_stripe_payment() remembers every event id and
// never records a second payment for the same invoice. If the invoice was
// already paid another way, the card payment is flagged on the invoice.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  const evt: Stripe.Event = verifiedEvent(stripe(), raw, signature, secret)

  if (evt.type !== 'checkout.session.completed') return { received: true, ignored: evt.type }
  // Platform-account events only. A completed session is recorded only for the
  // legacy company (stripe_use_platform_account); every other company's card
  // payments arrive on /api/stripe/connect/webhook. Subscription events (#239)
  // will be handled here too.
  return handleCheckoutCompleted(evt, 'platform', { db: adminClient(), notify: notifyPayment })
})
