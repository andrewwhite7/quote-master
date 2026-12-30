import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { invoiceCheckout } from '../../server/utils/invoiceCheckout'
import { publicInvoice, toCents, qaSandboxChargeRefusal } from '../../server/utils/stripe'
import { acct } from '../../server/utils/stripeConnect'

const link = { org_id: 'company', invoice_id: 'invoice' }
const row = { number: 12, data: { total: 100, deposit: { amount: 20 } }, deleted: false, checkout_session_id: null }
const sessions = { create: vi.fn(), retrieve: vi.fn(), expire: vi.fn() }
const claim = vi.fn()
const start = (amount: number, kind = 'custom', previous: string | null = null, token?: string) =>
  invoiceCheckout({} as never, link, { ...row, checkout_session_id: previous }, { amount, kind }, token)

describe('invoice checkout', () => {
  beforeEach(() => {
    sessions.create.mockResolvedValue({ id: 'cs_new' })
    claim.mockResolvedValue({ data: { id: 'invoice' } })
    const db = {
      from: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: claim,
    }
    const globals = {
      publicInvoice, toCents, acct, qaSandboxChargeRefusal,
      stripeKey: () => '', getOrg: () => ({ business: 'Sandbox' }),
      stripeForOrg: () => ({ client: { checkout: { sessions } }, stripeAccount: 'acct_company' }),
      releaseTerminalIntent: async () => {},
      adminClient: () => db, appOrigin: () => 'https://example.test', createError: (e: unknown) => e,
    }
    for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

  it.each([[100, 'balance'], [20, 'deposit'], [12.34, 'custom']] as const)('charges %s via connected card fields', async (amount, kind) => {
    await start(amount, kind)
    expect(sessions.create).toHaveBeenCalledWith(expect.objectContaining({
      ui_mode: 'elements', allowed_payment_method_types: ['card'],
      metadata: expect.objectContaining({ orgId: 'company', invoiceId: 'invoice', amount: String(amount * 100), kind }),
      line_items: [expect.objectContaining({ price_data: expect.objectContaining({ unit_amount: amount * 100 }) })],
    }), expect.objectContaining({ stripeAccount: 'acct_company', idempotencyKey: expect.any(String) }))
    expect(sessions.create.mock.calls[0]![0]).not.toHaveProperty('payment_method_types')
  })
  it.each([[0.49, 'custom'], [101, 'custom'], [19, 'deposit'], [99, 'balance']] as const)('rejects invalid %s %s', async (amount, kind) => {
    await expect(start(amount, kind)).rejects.toBeDefined()
    expect(sessions.create).not.toHaveBeenCalled()
  })
  it('keeps public checkout hosted and returns to the token page', async () => {
    await start(100, 'balance', null, 'token')
    expect(sessions.create.mock.calls[0]![0]).toMatchObject({ cancel_url: 'https://example.test/pay/token?canceled=1' })
  })
  it.each(['open', 'complete'])('blocks pay links during %s staff checkout until resolved', async status => {
    sessions.retrieve.mockResolvedValue({ id: 'old', status, metadata: { entry: 'staff' } })
    await expect(start(100, 'balance', 'old', 'token')).rejects.toMatchObject({ statusCode: 409 })
    expect(sessions.create).not.toHaveBeenCalled()
    expect(sessions.expire).not.toHaveBeenCalled()
  })
  it('fails closed on unknown Stripe outcome', async () => {
    sessions.retrieve.mockRejectedValue(new Error('network'))
    await expect(start(100, 'balance', 'old')).rejects.toThrow('network')
    expect(sessions.create).not.toHaveBeenCalled()
  })
  it('withholds checkout when another request wins the database update', async () => {
    claim.mockResolvedValue({ data: null })
    await expect(start(100, 'balance')).rejects.toMatchObject({ statusCode: 409 })
  })
})
