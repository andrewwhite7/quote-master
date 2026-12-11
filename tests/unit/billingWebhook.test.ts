import Stripe from 'stripe'
import { describe, expect, it } from 'vitest'
import { verifyStripeWebhookEvent } from '../../server/utils/billingSignature'

// A key-shaped stand-in. Verification never calls Stripe; this is not a live secret.
const KEY = 'sk_test_unit_test_only_not_real'
const SECRET = 'whsec_unit_test_only_not_real'

const payload = JSON.stringify({
  id: 'evt_test_company_billing',
  object: 'event',
  api_version: '2024-06-20',
  created: 1780272000,
  type: 'customer.subscription.updated',
  data: {
    object: {
      id: 'sub_123',
      object: 'subscription',
      status: 'trialing',
      customer: 'cus_123',
      metadata: { orgId: '11111111-1111-1111-1111-111111111111', kind: 'company_subscription' },
    },
  },
})

function headerFor(body: string, secret = SECRET) {
  return new Stripe(KEY).webhooks.generateTestHeaderString({ payload: body, secret })
}

describe('webhook signature', () => {
  it('accepts a header Stripe generated and rejects a bad one', () => {
    const header = headerFor(payload)
    const event = verifyStripeWebhookEvent(payload, header, SECRET, KEY)
    expect(event.type).toBe('customer.subscription.updated')
    expect(event.id).toBe('evt_test_company_billing')

    const tampered = payload.replace('trialing', 'active')
    expect(() => verifyStripeWebhookEvent(tampered, header, SECRET, KEY)).toThrow()
    expect(() => verifyStripeWebhookEvent(payload, header, 'whsec_other_secret', KEY)).toThrow()
    expect(() => verifyStripeWebhookEvent(payload, 't=1,v1=deadbeef', SECRET, KEY)).toThrow()
  })
})
