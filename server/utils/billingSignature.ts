import Stripe from 'stripe'

/**
 * Verify a webhook with Stripe's library. Tests call this with a header from
 * `stripe.webhooks.generateTestHeaderString` — the same check the route uses.
 * A bad signature throws. The secret key is only there because the client
 * constructor requires one; verification itself is local.
 */
export function verifyStripeWebhookEvent(
  payload: string | Buffer,
  signature: string,
  webhookSecret: string,
  secretKey: string,
): Stripe.Event {
  return new Stripe(secretKey).webhooks.constructEvent(payload, signature, webhookSecret)
}
