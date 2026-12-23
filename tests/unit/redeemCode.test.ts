import { afterEach, expect, it, vi } from 'vitest'
import { requireBillingManager, startCompanyCheckout } from '../../server/utils/companyBilling'

const { list, create, rpc } = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn(), rpc: vi.fn(),
}))
vi.mock('../../server/utils/stripe', () => ({
  stripeEnabled: () => true, stripeKey: () => '', qaSandboxChargeRefusal: () => null,
  stripe: () => ({ promotionCodes: { list }, checkout: { sessions: { create } } }),
}))
vi.mock('../../server/utils/team', () => ({
  caller: async () => ({ role: 'owner', user: { id: 'owner' } }),
  adminClient: () => ({ rpc, from: () => ({ update: () => ({ eq: async () => ({}) }) }) }),
}))
vi.mock('../../server/utils/quotes', () => ({ getOrg: async () => ({ qaSandbox: true }), appOrigin: () => 'https://example.org' }))
vi.mock('../../server/utils/ownerPayment', () => ({}))
vi.mock('../../app/utils/readBillingRow', () => ({ readBillingRow: async () => ({ data: { comped: false, had_subscription: false } }) }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

async function handler() {
  vi.stubEnv('STRIPE_PRICE_ID', 'price_test')
  vi.stubEnv('STRIPE_TRIAL_DAYS', '14')
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('readBody', async () => ({ orgId: 'org', code: ' QATESTER-DEC22 ' }))
  vi.stubGlobal('isUuid', () => true)
  vi.stubGlobal('createError', (error: unknown) => error)
  vi.stubGlobal('adminClient', () => ({ rpc }))
  vi.stubGlobal('stripeEnabled', () => true)
  vi.stubGlobal('requireBillingManager', requireBillingManager)
  vi.stubGlobal('startCompanyCheckout', startCompanyCheckout)
  const { default: redeem } = await import('../../server/api/billing/redeem-code.post')
  return () => redeem({} as Parameters<typeof redeem>[0])
}

it('applies a single-use platform promotion before trial and rejects replay after Stripe redemption', async () => {
  const redeem = await handler()
  rpc.mockResolvedValue({ data: 'invalid' })
  const promo = { id: 'promo_test', active: true, max_redemptions: 1, times_redeemed: 0 }
  list.mockResolvedValue({ data: [promo] })
  create.mockResolvedValue({ id: 'cs_test', url: 'https://example.org/checkout' })
  await expect(redeem()).resolves.toEqual({ url: 'https://example.org/checkout' })
  expect(list).toHaveBeenCalledWith({ code: 'QATESTER-DEC22', active: true })
  expect(create.mock.calls[0]![0]).toMatchObject({
    discounts: [{ promotion_code: promo.id }], payment_method_collection: 'if_required',
  })
  expect(create.mock.calls[0]![0].subscription_data).not.toHaveProperty('trial_period_days')
  promo.times_redeemed = 1
  await expect(redeem()).rejects.toMatchObject({ statusCode: 400 })
  expect(create).toHaveBeenCalledTimes(1)
})

it('keeps local redemption and throttling independent of Stripe', async () => {
  const redeem = await handler()
  rpc.mockResolvedValueOnce({ data: 'redeemed' }).mockResolvedValueOnce({ data: 'limited' })
  await expect(redeem()).resolves.toEqual({ comped: true })
  await expect(redeem()).rejects.toMatchObject({ statusCode: 429 })
  expect(list).not.toHaveBeenCalled()
})
