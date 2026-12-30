import { readFileSync } from 'node:fs'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type Stripe from 'stripe'
import { acct, accountColumns, clientForRoute, connectOnboardingFailure, connectRedirectBase, connectState, decideRoute, standardConnectAccount, type OrgStripeRow } from '../../server/utils/stripeConnect'
import { keyLivemode, stripeApiBase } from '../../server/utils/stripe'
import { handleCheckoutCompleted, handleConnectEvent, type Deps } from '../../server/utils/stripeWebhook'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const ACCT = 'acct_mine'
const base: OrgStripeRow = {
  stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_details_submitted: false,
  stripe_onboarding_complete: false, stripe_livemode: null, stripe_use_platform_account: false,
}
const ready = (over: Partial<OrgStripeRow> = {}): OrgStripeRow => ({ ...base, stripe_account_id: ACCT, stripe_charges_enabled: true, stripe_details_submitted: true, stripe_livemode: false, ...over })
const test = { enabled: true, liveKey: false }

describe('decideRoute (fail closed)', () => {
  it('refuses a company that has not connected', () => {
    expect(decideRoute(base, test)).toEqual({ kind: 'none', reason: 'not-connected' })
    expect(decideRoute(null, test).kind).toBe('none')
  })
  it('refuses when charges are not enabled', () => {
    expect(decideRoute(ready({ stripe_charges_enabled: false }), test)).toEqual({ kind: 'none', reason: 'charges-disabled' })
  })
  it('refuses a test account under a live key and the reverse', () => {
    expect(decideRoute(ready({ stripe_livemode: false }), { enabled: true, liveKey: true }).kind).toBe('none')
    expect(decideRoute(ready({ stripe_livemode: true }), test).kind).toBe('none')
    expect(decideRoute(ready({ stripe_livemode: null }), test).kind).toBe('none')
  })
  it('refuses everything when Stripe is not configured, even for the legacy company', () => {
    expect(decideRoute(ready(), { enabled: false, liveKey: false }).kind).toBe('none')
    expect(decideRoute({ ...base, stripe_use_platform_account: true }, { enabled: false, liveKey: false }).kind).toBe('none')
  })
  it('routes a ready company to its own account', () => {
    expect(decideRoute(ready(), test)).toEqual({ kind: 'connected', account: ACCT })
  })
  it('only the explicit flag allows the platform account', () => {
    expect(decideRoute({ ...base, stripe_use_platform_account: true }, test)).toEqual({ kind: 'legacy-platform' })
  })
  it('a ready connected account wins over the legacy flag', () => {
    expect(decideRoute(ready({ stripe_use_platform_account: true }), test)).toEqual({ kind: 'connected', account: ACCT })
  })
})

describe('clientForRoute', () => {
  const platform = vi.fn(() => ({ platform: true }) as unknown as Stripe)
  beforeEach(() => {
    platform.mockClear()
    ;(globalThis as { createError?: unknown }).createError = (e: object) => Object.assign(new Error('x'), e)
  })
  it('never touches the platform client for a company that is not ready', () => {
    expect(() => clientForRoute({ kind: 'none', reason: 'not-connected' }, platform)).toThrow()
    try { clientForRoute({ kind: 'none', reason: 'x' }, platform) } catch (e) { expect((e as { statusCode: number }).statusCode).toBe(409) }
    expect(platform).not.toHaveBeenCalled()
  })
  it('passes the company account for a connected company, none for legacy', () => {
    expect(clientForRoute({ kind: 'connected', account: ACCT }, platform).stripeAccount).toBe(ACCT)
    expect(clientForRoute({ kind: 'legacy-platform' }, platform).stripeAccount).toBeUndefined()
  })
  it('acct() adds stripeAccount only when connected', () => {
    expect(acct({ stripeAccount: ACCT }, { idempotencyKey: 'k' })).toEqual({ idempotencyKey: 'k', stripeAccount: ACCT })
    expect(acct({ stripeAccount: undefined })).toEqual({})
  })
})

describe('checkout code paths only get Stripe through stripeForOrg', () => {
  const src = (p: string) => readFileSync(new URL(`../../server/${p}`, import.meta.url), 'utf8')
  for (const file of ['utils/invoiceCheckout.ts', 'api/public/pay/[token]/session.get.ts']) {
    it(`${file} never calls the platform stripe() helper`, () => {
      const code = src(file).replace(/\/\/.*$/gm, '')
      expect(code).not.toMatch(/(^|[^.\w])stripe\(\)/)
      expect(code).toMatch(/stripeForOrg\(/)
    })
  }
  it('checkout passes the account on create, retrieve and expire', () => {
    const code = src('utils/invoiceCheckout.ts')
    // create uses the company account; retrieve and expire loop over `places`
    // (connected account first, then the platform account for legacy sessions).
    expect(code.match(/sessions\.create\([\s\S]*?acct\(onAccount/g)?.length).toBe(1)
    expect(code).toMatch(/places = stripeAccount \? \[onAccount, \{\}\] : \[onAccount\]/)
    expect(code).toMatch(/sessions\.retrieve\([^)]*acct\(where\)\)/)
    expect(code).toMatch(/sessions\.expire\([^)]*acct\(where\)\)/)
    expect(code.indexOf('stripeForOrg(')).toBeLessThan(code.indexOf('sessions.create('))
  })
})

describe('account state', () => {
  it('maps flags to a state', () => {
    expect(connectState(base)).toBe('not_connected')
    expect(connectState({ ...base, stripe_account_id: ACCT })).toBe('incomplete')
    expect(connectState(ready({ stripe_charges_enabled: false }))).toBe('restricted')
    expect(connectState(ready())).toBe('ready')
  })
  it('onboarding_complete means details submitted and charges enabled', () => {
    expect(accountColumns({ charges_enabled: true, payouts_enabled: false, details_submitted: true, livemode: false }).stripe_onboarding_complete).toBe(true)
    expect(accountColumns({ charges_enabled: true, payouts_enabled: false, details_submitted: false }).stripe_onboarding_complete).toBe(false)
  })
  it('reads Accounts v2 card payments, payouts, and requirements the same way', () => {
    const v2 = (card: string, payouts: string, waitingOnUser: boolean) => accountColumns({
      object: 'v2.core.account',
      livemode: false,
      configuration: { merchant: { capabilities: { card_payments: { status: card }, stripe_balance: { payouts: { status: payouts } } } } },
      requirements: { entries: waitingOnUser ? [{ awaiting_action_from: 'user' }] : [] },
    })
    expect(v2('active', 'active', false)).toMatchObject({ stripe_charges_enabled: true, stripe_payouts_enabled: true, stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false })
    expect(v2('pending', 'pending', true)).toMatchObject({ stripe_charges_enabled: false, stripe_details_submitted: false, stripe_onboarding_complete: false })
    expect(v2('pending', 'pending', false)).toMatchObject({ stripe_charges_enabled: false, stripe_details_submitted: true, stripe_onboarding_complete: false })
  })
})

// ---- webhooks, against a tiny in-memory database
function fakeDb(orgs: Record<string, Partial<OrgStripeRow> & { id: string }>, rpcOutcome: string | Error = 'paid') {
  const seen = new Set<string>()
  const rpc = vi.fn(async (_fn: string, args: { p_event_id: string }) => {
    if (rpcOutcome instanceof Error) return { data: null, error: { message: rpcOutcome.message } }
    if (seen.has(args.p_event_id)) return { data: 'replay', error: null }
    seen.add(args.p_event_id)
    return { data: rpcOutcome, error: null }
  })
  const updates: Array<{ id: string, patch: Record<string, unknown> }> = []
  const from = (_t: string) => {
    const f: Record<string, unknown> = {}
    const q = { col: '', val: '' }
    const rows = () => Object.values(orgs).filter((o) => String((o as Record<string, unknown>)[q.col]) === q.val)
    const chain = {
      select: () => chain,
      eq: (c: string, v: string) => { q.col = c; q.val = v; return chain },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      update: (patch: Record<string, unknown>) => ({ eq: async (_c: string, id: string) => { updates.push({ id, patch }); Object.assign(orgs[id]!, patch); return { error: null } } }),
    }
    return Object.assign(f, chain)
  }
  return { db: { from, rpc } as unknown as Deps['db'], rpc, updates }
}
const session = (over: Partial<Stripe.Checkout.Session> = {}) => ({
  id: 'cs_test_1', payment_status: 'paid', currency: 'usd', amount_total: 5000, payment_intent: 'pi_1',
  metadata: { orgId: ORG, invoiceId: 'inv1', amount: '5000' }, ...over,
}) as Stripe.Checkout.Session
const evt = (type: string, object: unknown, account?: string, id = 'evt_1', livemode = false) => ({ id, type, account, livemode, created: 1_800_000_000, data: { object } }) as unknown as Stripe.Event

describe('connect webhook', () => {
  let notify: Deps['notify']
  beforeEach(() => { notify = vi.fn(async () => {}) as unknown as Deps['notify'] })

  it('records a matching account once, and a replay is idempotent', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready() } })
    const e = evt('checkout.session.completed', session(), ACCT)
    expect((await handleConnectEvent(e, { db, notify })).outcome).toBe('paid')
    expect((await handleConnectEvent(e, { db, notify })).outcome).toBe('replay')
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(notify).toHaveBeenCalledTimes(1)
  })
  it('rejects an account mismatch, a missing account, and a company with no account', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready() }, [OTHER]: { id: OTHER, ...base } })
    expect((await handleConnectEvent(evt('checkout.session.completed', session(), 'acct_other'), { db, notify })).ignored).toBe('account mismatch')
    expect((await handleConnectEvent(evt('checkout.session.completed', session()), { db, notify })).ignored).toBe('account mismatch')
    const s = session({ metadata: { orgId: OTHER, invoiceId: 'i', amount: '5000' } as never })
    expect((await handleConnectEvent(evt('checkout.session.completed', s, ACCT), { db, notify })).ignored).toBe('account mismatch')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('rejects amount and currency mismatches', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready() } })
    expect((await handleConnectEvent(evt('checkout.session.completed', session({ amount_total: 4000 })), { db, notify })).ignored).toBeDefined()
    expect((await handleConnectEvent(evt('checkout.session.completed', session({ amount_total: 4000 }), ACCT), { db, notify })).ignored).toBe('amount mismatch')
    expect((await handleConnectEvent(evt('checkout.session.completed', session({ currency: 'eur' }), ACCT), { db, notify })).ignored).toBe('amount mismatch')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('ignores events whose livemode differs from the key mode', async () => {
    const orgs = { [ORG]: { id: ORG, ...ready() } }
    const { db, rpc, updates } = fakeDb(orgs)
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_unit_test')
    expect((await handleConnectEvent(evt('checkout.session.completed', session(), ACCT, 'evt_live', true), { db, notify })).ignored).toBe('mode mismatch')
    expect((await handleConnectEvent(evt('account.updated', { id: ACCT, charges_enabled: false }, ACCT, 'evt_live2', true), { db, notify })).ignored).toBe('mode mismatch')
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_live_unit_test')
    expect((await handleConnectEvent(evt('checkout.session.completed', session(), ACCT, 'evt_test'), { db, notify })).ignored).toBe('mode mismatch')
    expect((await handleConnectEvent(evt('account.application.deauthorized', { id: 'ca_1' }, ACCT, 'evt_test2'), { db, notify })).ignored).toBe('mode mismatch')
    vi.unstubAllEnvs()
    expect(rpc).not.toHaveBeenCalled()
    expect(updates).toHaveLength(0)
    expect(orgs[ORG]).toMatchObject({ stripe_charges_enabled: true })
  })
  it('platform events must also match usd and the checkout amount', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready(), stripe_account_id: null, stripe_use_platform_account: true } })
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session({ amount_total: 4000 })), 'platform', { db, notify })).ignored).toBe('amount mismatch')
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session({ currency: 'eur' })), 'platform', { db, notify })).ignored).toBe('amount mismatch')
    expect(rpc).not.toHaveBeenCalled()
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session()), 'platform', { db, notify })).outcome).toBe('paid')
  })
  it('ignores unpaid sessions', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready() } })
    expect((await handleConnectEvent(evt('checkout.session.completed', session({ payment_status: 'unpaid' }), ACCT), { db, notify })).ignored).toMatch(/payment_status/)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('a database error is thrown so Stripe retries', async () => {
    ;(globalThis as { createError?: unknown }).createError = (e: object) => Object.assign(new Error('x'), e)
    const { db } = fakeDb({ [ORG]: { id: ORG, ...ready() } }, new Error('db down'))
    await expect(handleConnectEvent(evt('checkout.session.completed', session(), ACCT), { db, notify })).rejects.toMatchObject({ statusCode: 500 })
  })
  it('account.updated syncs the flags for the account named by the event', async () => {
    const orgs = { [ORG]: { id: ORG, ...base, stripe_account_id: ACCT } }
    const { db, updates } = fakeDb(orgs)
    const a = { id: ACCT, charges_enabled: true, payouts_enabled: true, details_submitted: true, livemode: false }
    await handleConnectEvent(evt('account.updated', a, ACCT), { db, notify })
    expect(updates[0]!.patch).toMatchObject({ stripe_charges_enabled: true, stripe_payouts_enabled: true, stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false })
  })
  it('account.updated for an unknown account is ignored', async () => {
    const { db, updates } = fakeDb({ [ORG]: { id: ORG, ...ready() } })
    const r = await handleConnectEvent(evt('account.updated', { id: 'acct_x', charges_enabled: true }, 'acct_x'), { db, notify })
    expect(r.ignored).toBe('unknown account')
    expect(updates).toHaveLength(0)
  })
  it('deauthorization clears the flags so checkout fails closed', async () => {
    const orgs = { [ORG]: { id: ORG, ...ready({ stripe_payouts_enabled: true, stripe_onboarding_complete: true }) } }
    const { db } = fakeDb(orgs)
    await handleConnectEvent(evt('account.application.deauthorized', { id: 'ca_1' }, ACCT), { db, notify })
    expect(orgs[ORG]).toMatchObject({ stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_onboarding_complete: false })
    expect(decideRoute(orgs[ORG], test).kind).toBe('none')
  })
  it('deauthorization also clears the dead account id so reconnecting starts fresh', async () => {
    const orgs = { [ORG]: { id: ORG, ...ready() } }
    const { db } = fakeDb(orgs)
    await handleConnectEvent(evt('account.application.deauthorized', { id: 'ca_1' }, ACCT), { db, notify })
    expect(orgs[ORG]).toMatchObject({ stripe_account_id: null, stripe_livemode: null, stripe_details_submitted: false, stripe_terminal_location_id: null })
    expect(decideRoute(orgs[ORG], test)).toEqual({ kind: 'none', reason: 'not-connected' })
  })
})

describe('keyLivemode', () => {
  it('treats sk_live and rk_live as live', () => {
    expect(keyLivemode('sk_live_abc')).toBe(true)
    expect(keyLivemode('rk_live_abc')).toBe(true)
    expect(keyLivemode(' RK_LIVE_abc ')).toBe(true)
  })
  it('treats test keys, empty and unknown keys as not live', () => {
    expect(keyLivemode('sk_test_abc')).toBe(false)
    expect(keyLivemode('rk_test_abc')).toBe(false)
    expect(keyLivemode('')).toBe(false)
    expect(keyLivemode('nonsense')).toBe(false)
  })
  it('reads STRIPE_SECRET_KEY by default', () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'rk_live_unit_test')
    expect(keyLivemode()).toBe(true)
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_unit_test')
    expect(keyLivemode()).toBe(false)
    vi.unstubAllEnvs()
  })
})

describe('Connect onboarding helpers', () => {
  it('creates a Standard account without the deprecated type parameter', () => {
    const params = standardConnectAccount(ORG)
    expect(params).toEqual({
      dashboard: 'full',
      identity: { country: 'us' },
      metadata: { orgId: ORG },
      defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
      configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
      include: ['configuration.merchant', 'requirements'],
    })
  })

  it('turns a Connect-not-enabled Stripe error into a safe 503 and hides other Stripe text', () => {
    const platform = connectOnboardingFailure(Object.assign(new Error('You can only create new accounts if you\'ve signed up for Connect, see https://dashboard.stripe.com/account/applications/settings'), { type: 'StripeInvalidRequestError' }))
    expect(platform).toMatchObject({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.' })
    expect(platform.statusMessage).not.toContain('dashboard.stripe.com')
    expect(platform.log).toContain('signed up for Connect')
    const v1 = connectOnboardingFailure(Object.assign(new Error('Stripe no longer recommends Accounts v1 for new Connect integrations.'), { type: 'StripeInvalidRequestError' }))
    expect(v1).toMatchObject({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.' })
    const other = connectOnboardingFailure(Object.assign(new Error('No such account: acct_123'), { type: 'StripeInvalidRequestError', code: 'resource_missing' }))
    expect(other).toMatchObject({ statusCode: 502, statusMessage: 'Could not open Stripe. Try again in a moment.' })
    expect(other.statusMessage).not.toContain('acct_')
    expect(other.log).toContain('resource_missing')
  })

  it('builds an https return origin and allows http only on localhost', () => {
    expect(connectRedirectBase('https://dev.example.test', '')).toBe('https://dev.example.test')
    expect(connectRedirectBase('http://dev.example.test', 'https,http')).toBe('https://dev.example.test')
    expect(connectRedirectBase('http://dev.example.test', 'HTTPS')).toBe('https://dev.example.test')
    expect(connectRedirectBase('http://qa.squatchflow.com', '')).toBe('https://qa.squatchflow.com')
    expect(connectRedirectBase('http://localhost:3456', '')).toBe('http://localhost:3456')
    expect(connectRedirectBase('http://127.0.0.1:3000', '')).toBe('http://127.0.0.1:3000')
    expect(connectRedirectBase('not a url', 'https')).toBe('')
  })

  it('uses STRIPE_API_BASE only for a local e2e stand-in', () => {
    expect(stripeApiBase({ STRIPE_API_BASE: 'http://localhost:3457', STRIPE_SECRET_KEY: 'sk_test_x' })?.origin).toBe('http://localhost:3457')
    expect(stripeApiBase({ STRIPE_API_BASE: 'http://localhost:3457', STRIPE_SECRET_KEY: 'sk_test_x', VERCEL: '1' })).toBeNull()
    expect(stripeApiBase({ STRIPE_API_BASE: 'http://localhost:3457', STRIPE_SECRET_KEY: 'sk_live_x' })).toBeNull()
    expect(stripeApiBase({ STRIPE_API_BASE: 'https://evil.example', STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull()
    expect(stripeApiBase({ STRIPE_API_BASE: 'not a url', STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull()
    expect(stripeApiBase({ STRIPE_SECRET_KEY: 'sk_test_x' })).toBeNull()
  })
})

describe('platform webhook', () => {
  const notify = vi.fn(async () => {}) as unknown as Deps['notify']
  it('ignores a completed session for a company that is not legacy-flagged', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...ready() } })
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session()), 'platform', { db, notify })).ignored).toBe('org not on platform account')
    expect(rpc).not.toHaveBeenCalled()
  })
  it('ignores an event that names a connected account', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...base, stripe_use_platform_account: true } })
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session(), ACCT), 'platform', { db, notify })).ignored).toBeDefined()
    expect(rpc).not.toHaveBeenCalled()
  })
  it('records for the legacy company as before', async () => {
    const { db, rpc } = fakeDb({ [ORG]: { id: ORG, ...base, stripe_use_platform_account: true } })
    expect((await handleCheckoutCompleted(evt('checkout.session.completed', session()), 'platform', { db, notify })).outcome).toBe('paid')
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})
