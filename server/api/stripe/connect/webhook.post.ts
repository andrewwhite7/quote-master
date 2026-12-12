import process from 'node:process'
import type Stripe from 'stripe'

// Stripe → us, events on CONNECTED accounts ("Events on Connected accounts"
// endpoint, secret STRIPE_CONNECT_WEBHOOK_SECRET). Every event names its
// account in evt.account, and we check it against the company's own account
// before anything is recorded. See server/utils/stripeWebhook.ts.
export default defineEventHandler(async (event) => {
  const secret = process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim()
  if (!secret || !stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Stripe is not set up' })
  const signature = getHeader(event, 'stripe-signature')
  const raw = await readRawBody(event, false)
  if (!signature || !raw) throw createError({ statusCode: 400, statusMessage: 'Missing signature' })

  let evt: Stripe.Event
  try {
    evt = stripe().webhooks.constructEvent(raw, signature, secret)
  } catch {
    throw createError({ statusCode: 400, statusMessage: 'Bad signature' })
  }
  return handleConnectEvent(evt, realWebhookDeps())
})
