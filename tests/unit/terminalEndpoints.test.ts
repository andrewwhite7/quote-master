import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicInvoice, toCents } from '../../server/utils/stripe'
import { terminalChargeAmount, assertChargeable, recordedTerminalPayment, TERMINAL_ENTRY } from '../../server/utils/terminalPay'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

let role: 'owner' | 'admin' | 'tech' | null
let job: Record<string, unknown>
let invoice: Record<string, unknown>
let route: { kind: string, account?: string }
let orgStripe: Record<string, unknown>
const tokensCreate = vi.fn()
const locationsCreate = vi.fn()
const locationsRetrieve = vi.fn()
const accountsRetrieve = vi.fn()
const intentsCreate = vi.fn()
const intentsRetrieve = vi.fn()
const intentsCancel = vi.fn()
const sessionsRetrieve = vi.fn()
const sessionsExpire = vi.fn()
const rpc = vi.fn()
const invoiceUpdate = vi.fn()

function db() {
  return {
    rpc,
    from: (table: string) => {
      const q: Record<string, unknown> = {}
      const chain: Record<string, unknown> = {
        select: () => chain,
        update: (patch: Record<string, unknown>) => { invoiceUpdate(table, patch); return chain },
        eq: () => chain,
        is: () => chain,
        maybeSingle: async () => {
          if (table === 'jobs') return { data: { data: job } }
          if (table === 'organizations') return { data: orgStripe }
          if (table === 'invoices') return { data: { number: 7, data: invoice, deleted: false, checkout_session_id: invoice.checkout_session_id ?? null, terminal_payment_intent_id: invoice.terminal_payment_intent_id ?? null } }
          return { data: null }
        },
      }
      return Object.assign(q, chain)
    },
  }
}

beforeEach(() => {
  role = 'tech'
  job = { assigneeId: 'me', invoiceId: 'inv1', jobId: 'job' }
  invoice = { jobId: 'job', total: 80 }
  route = { kind: 'connected', account: 'acct_shop' }
  orgStripe = { stripe_terminal_location_id: 'tml_1', name: 'Shop', settings: { businessName: 'Summit Garage Doors' } }
  tokensCreate.mockReset().mockResolvedValue({ secret: 'pst_test_secret' })
  locationsCreate.mockReset().mockResolvedValue({ id: 'tml_new', display_name: 'Summit Garage Doors' })
  locationsRetrieve.mockReset().mockResolvedValue({ id: 'tml_1', display_name: 'Summit Garage Doors' })
  accountsRetrieve.mockReset().mockResolvedValue({ company: { address: { line1: '1 Main', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } })
  intentsCreate.mockReset().mockResolvedValue({ id: 'pi_1', client_secret: 'pi_1_secret', amount: 8000, status: 'requires_payment_method', metadata: {} })
  intentsRetrieve.mockReset()
  intentsCancel.mockReset().mockResolvedValue({})
  sessionsRetrieve.mockReset()
  sessionsExpire.mockReset()
  rpc.mockReset().mockResolvedValue({ data: 'paid', error: null })
  invoiceUpdate.mockReset()
  const stripeClient = {
    terminal: { connectionTokens: { create: tokensCreate }, locations: { create: locationsCreate, retrieve: locationsRetrieve } },
    accounts: { retrieve: accountsRetrieve },
    paymentIntents: { create: intentsCreate, retrieve: intentsRetrieve, cancel: intentsCancel },
    checkout: { sessions: { retrieve: sessionsRetrieve, expire: sessionsExpire } },
  }
  const globals = {
    defineEventHandler: (fn: unknown) => fn,
    readBody: async (e: { body: unknown }) => e.body,
    setHeader: vi.fn(),
    isUuid: (s: unknown) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s),
    caller: async (_e: unknown, orgId: string) => {
      if (!role || orgId !== ORG) throw Object.assign(new Error('no'), { statusCode: orgId !== ORG ? 403 : 401, statusMessage: 'denied' })
      return { role, user: { id: 'me' } }
    },
    adminClient: db,
    createError: (e: unknown) => e,
    publicInvoice, toCents,
    orgPaymentRoute: async () => route,
    stripeForOrg: async () => ({ client: stripeClient, stripeAccount: 'acct_shop' }),
    stripeTestMode: () => true,
    stripeKey: () => 'sk_test_x',
    getOrg: async () => ({ business: 'Summit Garage Doors', qaSandbox: true }),
    qaSandboxChargeRefusal: () => null,
    acct: (o: { stripeAccount?: string }, extra = {}) => o.stripeAccount ? { ...extra, stripeAccount: o.stripeAccount } : extra,
    staffInvoice: async (_e: unknown, body: { orgId: string, invoiceId?: string, jobId?: string }) => {
      if (body.orgId !== ORG || !role) throw Object.assign(new Error('no'), { statusCode: 403 })
      if (role === 'tech') {
        const ids = Array.isArray(job.assigneeIds) ? job.assigneeIds as string[] : [job.assigneeId]
        if (!ids.includes('me')) throw Object.assign(new Error('no'), { statusCode: 403 })
      }
      return { orgId: ORG, role, user: { id: 'me' }, invoiceId: 'inv1', jobId: 'job', row: { number: 7, data: invoice, deleted: false, checkout_session_id: null, terminal_payment_intent_id: invoice.terminal_payment_intent_id ?? null } }
    },
    ensureTerminalLocation: async () => ({ locationId: 'tml_1', stripeAccount: 'acct_shop', displayName: 'Summit Garage Doors' }),
    createTerminalIntent: async (opts: { expectedBalance: unknown, kind: unknown, customAmount?: unknown, row: { data: { total: number } } }) => {
      const inv = publicInvoice(7, opts.row.data as never)
      if (opts.expectedBalance !== inv.balance) throw Object.assign(new Error('changed'), { statusCode: 409 })
      const picked = terminalChargeAmount(inv, opts.kind, opts.customAmount)
      const cents = assertChargeable(inv, picked.amount)
      const intent = await intentsCreate({ amount: cents, allowed_payment_method_types: ['card_present'] }, { stripeAccount: 'acct_shop' })
      return { intent: { ...intent, amount: cents, client_secret: 'pi_1_secret' }, reused: false }
    },
    recordedTerminalPayment,
    TERMINAL_ENTRY,
    notifyPayment: vi.fn(),
  }
  for (const [k, v] of Object.entries(globals)) vi.stubGlobal(k, v)
})
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.clearAllMocks() })

const token = async () => (await import('../../server/api/terminal/connection-token.post')).default as unknown as (e: unknown) => Promise<{ secret: string }>
const intent = async () => (await import('../../server/api/terminal/intent.post')).default as unknown as (e: unknown) => Promise<{ amount: number, clientSecret: string }>
const status = async () => (await import('../../server/api/terminal/status.post')).default as unknown as (e: unknown) => Promise<{ state: string }>

describe('terminal auth and tenant isolation', () => {
  it('refuses a caller from another company', async () => {
    await expect((await token())({ body: { orgId: OTHER } })).rejects.toMatchObject({ statusCode: 403 })
    expect(tokensCreate).not.toHaveBeenCalled()
  })
  it('refuses a signed-out caller', async () => {
    role = null
    await expect((await token())({ body: { orgId: ORG } })).rejects.toMatchObject({ statusCode: 401 })
  })
  it('creates a connection token on the connected account', async () => {
    await expect((await token())({ body: { orgId: ORG } })).resolves.toMatchObject({ secret: 'pst_test_secret' })
    expect(tokensCreate).toHaveBeenCalledWith({ location: 'tml_1' }, { stripeAccount: 'acct_shop' })
  })
  it('does not create a token when Stripe is not connected', async () => {
    route = { kind: 'none' }
    await expect((await token())({ body: { orgId: ORG } })).rejects.toMatchObject({ statusCode: 409 })
    expect(tokensCreate).not.toHaveBeenCalled()
  })
})

describe('terminal PaymentIntent amount', () => {
  it('derives the remaining balance and ignores a client amount', async () => {
    const result = await (await intent())({ body: { orgId: ORG, jobId: 'job', invoiceId: 'other', kind: 'balance', amount: 1, balance: 80 } })
    expect(result.amount).toBe(80)
    expect(intentsCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: 8000, allowed_payment_method_types: ['card_present'] }), { stripeAccount: 'acct_shop' })
  })
  it('rejects a stale balance', async () => {
    await expect((await intent())({ body: { orgId: ORG, jobId: 'job', kind: 'balance', amount: 80, balance: 70 } })).rejects.toMatchObject({ statusCode: 409 })
    expect(intentsCreate).not.toHaveBeenCalled()
  })
  it('charges a remaining deposit from the invoice', async () => {
    invoice = { jobId: 'job', total: 80, deposit: { type: 'amount', value: 20, amount: 20, requestedAt: '2026-12-01T00:00:00Z' } }
    const result = await (await intent())({ body: { orgId: ORG, jobId: 'job', kind: 'deposit', amount: 99, balance: 80 } })
    expect(result.amount).toBe(20)
  })
})

describe('terminal status idempotency', () => {
  it('reports paid from the recorded invoice payment without creating another charge', async () => {
    invoice.payments = [{ by: 'stripe', amount: 80, stripe: { sessionId: 'pi_1', paymentIntentId: 'pi_1' } }]
    invoice.terminal_payment_intent_id = 'pi_1'
    await expect((await status())({ body: { orgId: ORG, jobId: 'job', paymentIntentId: 'pi_1' } })).resolves.toMatchObject({ state: 'paid', amount: 80 })
    expect(rpc).not.toHaveBeenCalled()
    expect(intentsCreate).not.toHaveBeenCalled()
  })
})
