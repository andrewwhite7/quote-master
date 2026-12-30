import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publicInvoice, toCents } from '../../server/utils/stripe'

const body = { jobId: 'job', orgId: 'org', invoiceId: 'unrelated', action: 'status', attempt: 'cs_current' }
const retrieve = vi.fn()
const expire = vi.fn()
let handler: (event: unknown) => Promise<unknown>
let job: Record<string, unknown>
let invoice: Record<string, unknown>
let route: { kind: string }

beforeEach(async () => {
  vi.stubEnv('STRIPE_PUBLISHABLE_KEY', 'pk_test_example')
  vi.stubGlobal('stripeTestMode', () => true)
  route = { kind: 'connected' }
  job = { assigneeId: 'me', invoiceId: 'assigned' }
  invoice = { jobId: 'job', total: 80 }
  const db = { from: (table: string) => {
    const query = {
      eq: (key: string, value: string) => {
        if (key === 'id') expect(value).toBe(table === 'jobs' ? 'job' : 'assigned')
        return query
      },
      select: () => query,
      maybeSingle: () => ({ data: table === 'jobs' ? { data: job } : { number: 1, data: invoice, checkout_session_id: 'cs_current' } }),
    }
    return query
  } }
  const globals = {
    defineEventHandler: (fn: typeof handler) => fn, readBody: () => body, setHeader: vi.fn(),
    caller: () => ({ role: 'tech', user: { id: 'me' } }), adminClient: () => db,
    selectInvoicePayRow: async () => ({ data: { number: 1, data: invoice, deleted: false, checkout_session_id: 'cs_current', terminal_payment_intent_id: null } }),
    isUuid: () => true, createError: (e: unknown) => e, publicInvoice, toCents,
    stripeForOrg: () => ({ client: { checkout: { sessions: { retrieve, expire } } } }),
    orgPaymentRoute: () => route,
    acct: () => ({}), getOrg: () => ({}), stripeKey: () => '', qaSandboxChargeRefusal: () => null,
  }
  for (const [name, value] of Object.entries(globals)) vi.stubGlobal(name, value)
  handler = (await import('../../server/api/invoices/charge.post')).default as unknown as typeof handler
  body.action = 'status'
})
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('company without Stripe', () => {
  it('reports stripe_not_connected on load and never reaches Stripe', async () => {
    route = { kind: 'none' }
    body.action = 'status'
    await expect(handler({})).resolves.toMatchObject({ state: 'stripe_not_connected' })
    expect(retrieve).not.toHaveBeenCalled()
  })
  it('keeps the flow for a connected company', async () => {
    retrieve.mockResolvedValue({ status: 'open', metadata, client_secret: 'example', amount_total: 2000 })
    await expect(handler({})).resolves.toMatchObject({ state: 'open' })
  })
})

const metadata = { invoiceId: 'assigned', orgId: 'org', entry: 'staff', balance: '8000' }
describe('assigned technician card collection', () => {
  it('lets a second assigned technician collect on the same job', async () => {
    job.assigneeId = 'other'
    job.assigneeIds = ['other', 'me']
    retrieve.mockResolvedValue({ status: 'open', metadata, client_secret: 'example', amount_total: 2000 })
    await expect(handler({})).resolves.toMatchObject({ state: 'open' })
  })
  it('rejects another technician and mismatched job links', async () => {
    job.assigneeId = 'other'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 403 })
    job.assigneeId = 'me'
    invoice.jobId = 'other'
    await expect(handler({})).rejects.toMatchObject({ statusCode: 404 })
    expect(retrieve).not.toHaveBeenCalled()
  })
  it('waits for the exact webhook payment before reporting success', async () => {
    retrieve.mockResolvedValue({ status: 'complete', metadata, payment_status: 'paid' })
    invoice.payments = [{ by: 'stripe', amount: 10, stripe: { sessionId: 'older' } }]
    await expect(handler({})).resolves.toMatchObject({ state: 'pending' })
    invoice.payments = [{ by: 'stripe', amount: 80, stripe: { sessionId: body.attempt } }]
    await expect(handler({})).resolves.toMatchObject({ state: 'paid', amount: 80, balance: 0, status: 'paid' })
  })
  it('can resume the same attempt but withholds the secret after a balance change', async () => {
    retrieve.mockResolvedValue({ status: 'open', metadata, client_secret: 'example', amount_total: 2000 })
    await expect(handler({})).resolves.toMatchObject({ state: 'open', secret: 'example', amount: 20 })
    invoice.total = 70
    const result = await handler({})
    expect(result).toMatchObject({ state: 'changed' })
    expect(result).not.toHaveProperty('secret')
  })
  it('only cancels an open session, never a completed charge', async () => {
    body.action = 'cancel'
    retrieve.mockResolvedValue({ status: 'complete', metadata })
    await expect(handler({})).resolves.toMatchObject({ state: 'pending' })
    expect(expire).not.toHaveBeenCalled()
    retrieve.mockResolvedValue({ status: 'open', metadata })
    await expect(handler({})).resolves.toMatchObject({ state: 'ready' })
    expect(expire).toHaveBeenCalledOnce()
  })
})
