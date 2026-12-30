import process from 'node:process'
import { handleConnectEvent, verifiedEvent } from '../../../utils/stripeWebhook'
import { notifyPayment } from '../../../utils/stripeNotify'

// Stripe → us, for events on connected accounts ("Events on Connected accounts"
// endpoint in the Stripe dashboard; secret STRIPE_CONNECT_WEBHOOK_SECRET).
// Handles account.updated, account.application.deauthorized and
// checkout.session.completed and payment_intent.succeeded (Tap to Pay). Every event carries evt.account, which must match
// the company's saved account before anything is recorded.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe Connect is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })
  const evt = verifiedEvent(stripe(), raw, signature, secret)
  return handleConnectEvent(evt, { db: adminClient(), notify: notifyPayment })
})
