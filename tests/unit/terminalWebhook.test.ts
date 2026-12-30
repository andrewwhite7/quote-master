import { beforeEach, describe, expect, it, vi } from 'vitest'
import type Stripe from 'stripe'
import { handleConnectEvent, handleTerminalPaymentSucceeded, type Deps } from '../../server/utils/stripeWebhook'

const ORG = '11111111-1111-4111-8111-111111111111'
const ACCT = 'acct_mine'

function fakeDb() {
  const rpc = vi.fn(async () => ({ data: 'paid', error: null }))
  const from = () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: { stripe_account_id: ACCT, stripe_use_platform_account: false }, error: null }),
    }
    return chain
  }
  return { db: { from, rpc } as unknown as Deps['db'], rpc }
}

const pi = (over: Partial<Stripe.PaymentIntent> = {}) => ({
  id: 'pi_tap_1', object: 'payment_intent', status: 'succeeded', currency: 'usd', amount: 5000,
  metadata: { orgId: ORG, invoiceId: 'inv1', entry: 'terminal', amount: '5000' },
  ...over,
}) as Stripe.PaymentIntent

const evt = (object: unknown, account?: string, id = 'evt_tap', livemode = false) =>
  ({ id, type: 'payment_intent.succeeded', account, livemode, created: 1_800_000_000, data: { object } }) as unknown as Stripe.Event

describe('terminal webhook', () => {
  let notify: Deps['notify']
  beforeEach(() => {
    notify = vi.fn(async () => {}) as unknown as Deps['notify']
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_unit_test')
  })

  it('records a matching connected-account tap once', async () => {
    const { db, rpc } = fakeDb()
    expect((await handleConnectEvent(evt(pi(), ACCT), { db, notify })).outcome).toBe('paid')
    expect(rpc).toHaveBeenCalledWith('record_stripe_payment', expect.objectContaining({ p_session_id: 'pi_tap_1', p_amount: 50 }))
    expect(notify).toHaveBeenCalledOnce()
  })
  it('ignores checkout PaymentIntents and account mismatches', async () => {
    const { db, rpc } = fakeDb()
    expect((await handleTerminalPaymentSucceeded(evt(pi({ metadata: { orgId: ORG, invoiceId: 'inv1', amount: '5000' } }), 'connect'), { db, notify })).ignored).toBe('not terminal')
    expect((await handleConnectEvent(evt(pi(), 'acct_other'), { db, notify })).ignored).toBe('account mismatch')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('ignores amount mismatches and live/test mixups', async () => {
    const { db, rpc } = fakeDb()
    expect((await handleConnectEvent(evt(pi({ amount: 4000 }), ACCT), { db, notify })).ignored).toBe('amount mismatch')
    expect((await handleConnectEvent(evt(pi(), ACCT, 'evt_live', true), { db, notify })).ignored).toBe('mode mismatch')
    expect(rpc).not.toHaveBeenCalled()
  })
})
