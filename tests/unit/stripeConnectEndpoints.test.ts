import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { ORG_STRIPE_COLUMNS, accountColumns, connectState, requireOwnerOrAdmin as realRequire, standardConnectAccount } from '../../server/utils/stripeConnect'

// The handlers use Nuxt auto-imports; stub them so the real handler code runs.
const ORG = '11111111-1111-4111-8111-111111111111'
const g = globalThis as Record<string, unknown>
let role: 'owner' | 'admin' | 'tech' | null
let row: Record<string, unknown>
const accountsCreate = vi.fn()
const accountsRetrieve = vi.fn()
const linksCreate = vi.fn()

function db() {
  return {
    from: () => {
      let mode: 'select' | 'update' = 'select'
      let patch: Record<string, unknown> = {}
      let guardNull = false
      const c: Record<string, unknown> = {
        select: () => c,
        update: (p: Record<string, unknown>) => { mode = 'update'; patch = p; return c },
        eq: () => c,
        is: () => { guardNull = true; return c },
        maybeSingle: async () => ({ data: row, error: null }),
        then: (res: (v: unknown) => void) => {
          // update ... where stripe_account_id is null: atomic, first one wins
          if (mode === 'update' && guardNull && row.stripe_account_id) return res({ data: [], error: null })
          if (mode === 'update') Object.assign(row, patch)
          return res({ data: [{ stripe_account_id: row.stripe_account_id }], error: null })
        },
      }
      return c
    },
  }
}

beforeEach(() => {
  role = 'owner'
  row = { stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_details_submitted: false, stripe_onboarding_complete: false, stripe_livemode: null, stripe_use_platform_account: false }
  accountsCreate.mockReset().mockResolvedValue({ id: 'acct_new', livemode: false })
  accountsRetrieve.mockReset()
  linksCreate.mockReset().mockResolvedValue({ url: 'https://connect.stripe.test/setup' })
  Object.assign(g, {
    createError,
    defineEventHandler: (f: unknown) => f,
    readBody: async (e: { body: unknown }) => e.body,
    getQuery: (e: { query: unknown }) => e.query,
    setHeader: () => {},
    isUuid: (s: unknown) => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s),
    caller: async (_e: unknown, orgId: string) => {
      if (orgId !== ORG || !role) throw createError({ statusCode: 403, statusMessage: 'You are not on this team' })
      return { user: { id: 'u' }, role }
    },
    requireOwnerOrAdmin: realRequire,
    adminClient: db,
    stripeEnabled: () => true,
    stripeKey: () => 'sk_test_x',
    keyLivemode: () => false,
    appOrigin: () => 'https://dev.example.test',
    stripe: () => ({
      accounts: { create: accountsCreate, retrieve: accountsRetrieve },
      accountLinks: { create: linksCreate },
      v2: { core: { accounts: { create: accountsCreate, retrieve: accountsRetrieve }, accountLinks: { create: linksCreate } } },
    }),
    ORG_STRIPE_COLUMNS, accountColumns, connectState,
  })
})

const onboard = async () => (await import('../../server/api/stripe/connect/onboard.post')).default as unknown as (e: unknown) => Promise<{ url: string }>
const status = async () => (await import('../../server/api/stripe/connect/status.get')).default as unknown as (e: unknown) => Promise<Record<string, unknown>>

describe('POST /api/stripe/connect/onboard', () => {
  it('a tech gets 403 and nothing is created', async () => {
    role = 'tech'
    await expect((await onboard())({ body: { orgId: ORG } })).rejects.toMatchObject({ statusCode: 403 })
    expect(accountsCreate).not.toHaveBeenCalled()
  })
  it('another company’s owner gets 403', async () => {
    await expect((await onboard())({ body: { orgId: '22222222-2222-4222-8222-222222222222' } })).rejects.toMatchObject({ statusCode: 403 })
    expect(accountsCreate).not.toHaveBeenCalled()
  })
  it('return/refresh URLs go back to an allowed entry point; anything else is /settings', async () => {
    const h = await onboard()
    const urls = async (entry?: unknown) => {
      linksCreate.mockClear()
      await h({ body: { orgId: ORG, entry } })
      const onboarding = (linksCreate.mock.calls[0]![0] as { use_case: { account_onboarding: { return_url: string, refresh_url: string } } }).use_case.account_onboarding
      return [onboarding.return_url, onboarding.refresh_url]
    }
    const o = 'https://dev.example.test'
    expect(await urls('/')).toEqual([`${o}/?stripe=return`, `${o}/?stripe=refresh`])
    expect(await urls('/onboarding?step=4')).toEqual([`${o}/onboarding?step=4&stripe=return`, `${o}/onboarding?step=4&stripe=refresh`])
    for (const bad of ['//evil.test', 'https://evil.test', '/settings?a=b', undefined]) {
      expect(await urls(bad)).toEqual([`${o}/settings?stripe=return`, `${o}/settings?stripe=refresh`])
    }
  })
  it('creates a Standard account once; a second click reuses it; the response has only a url', async () => {
    const h = await onboard()
    const a = await h({ body: { orgId: ORG } })
    const b = await h({ body: { orgId: ORG } })
    expect(accountsCreate).toHaveBeenCalledTimes(1)
    expect(accountsCreate.mock.calls[0]![0]).toEqual(standardConnectAccount(ORG))
    expect(accountsCreate.mock.calls[0]![0]).not.toHaveProperty('type')
    expect(accountsCreate.mock.calls[0]![1].idempotencyKey).toMatch(new RegExp(`^connect-account:${ORG}:[0-9a-f-]{36}$`))
    expect(linksCreate.mock.calls[0]![0]).toEqual({
      account: 'acct_new',
      use_case: {
        type: 'account_onboarding',
        account_onboarding: {
          return_url: 'https://dev.example.test/settings?stripe=return',
          refresh_url: 'https://dev.example.test/settings?stripe=refresh',
        },
      },
    })
    expect(Object.keys(a)).toEqual(['url'])
    expect(b.url).toBe(a.url)
    expect(JSON.stringify(a)).not.toContain('acct_')
  })
  it('a Stripe rejection is a handled error and does not leak Stripe’s message', async () => {
    accountsCreate.mockRejectedValue(Object.assign(new Error('Stripe no longer recommends Accounts v1 for new Connect integrations. enable Accounts v1 support in the Dashboard.'), { type: 'StripeInvalidRequestError', statusCode: 400 }))
    await expect((await onboard())({ body: { orgId: ORG } })).rejects.toMatchObject({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet.' })
    expect(linksCreate).not.toHaveBeenCalled()
    row.stripe_account_id = 'acct_new'
    linksCreate.mockRejectedValue(Object.assign(new Error('No such account: acct_secret'), { type: 'StripeInvalidRequestError', code: 'resource_missing', statusCode: 400 }))
    const err = await (await onboard())({ body: { orgId: ORG } }).then(() => null, (e: { statusCode?: number, statusMessage?: string, message?: string }) => e)
    expect(err).toMatchObject({ statusCode: 502, statusMessage: 'Could not open Stripe. Try again in a moment.' })
    expect(JSON.stringify(err)).not.toContain('acct_')
    expect(accountsCreate).toHaveBeenCalledTimes(1)
  })
  it('sends Stripe https return URLs for a public host, even when the request arrived as http', async () => {
    g.appOrigin = () => 'http://qa.squatchflow.com'
    const h = await onboard()
    await h({ body: { orgId: ORG } })
    expect(linksCreate.mock.calls.at(-1)![0]).toMatchObject({
      use_case: {
        account_onboarding: {
          return_url: 'https://qa.squatchflow.com/settings?stripe=return',
          refresh_url: 'https://qa.squatchflow.com/settings?stripe=refresh',
        },
      },
    })
  })
})

describe('GET /api/stripe/connect/status', () => {
  it('a tech gets 403', async () => {
    role = 'tech'
    await expect((await status())({ query: { orgId: ORG } })).rejects.toMatchObject({ statusCode: 403 })
  })
  it('not connected: no Stripe call', async () => {
    const r = await (await status())({ query: { orgId: ORG } })
    expect(r).toMatchObject({ state: 'not_connected', chargesEnabled: false })
    expect(accountsRetrieve).not.toHaveBeenCalled()
  })
  it('syncs from Stripe and reports ready, without the account id', async () => {
    row.stripe_account_id = 'acct_new'
    accountsRetrieve.mockResolvedValue({ charges_enabled: true, payouts_enabled: true, details_submitted: true, livemode: false })
    const r = await (await status())({ query: { orgId: ORG } })
    expect(r).toMatchObject({ state: 'ready', chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true })
    expect(JSON.stringify(r)).not.toContain('acct_')
    expect(row.stripe_onboarding_complete).toBe(true)
  })
  it('incomplete and restricted', async () => {
    row.stripe_account_id = 'acct_new'
    accountsRetrieve.mockResolvedValue({ charges_enabled: false, payouts_enabled: false, details_submitted: false, livemode: false })
    expect((await (await status())({ query: { orgId: ORG } })).state).toBe('incomplete')
    accountsRetrieve.mockResolvedValue({ charges_enabled: false, payouts_enabled: false, details_submitted: true, livemode: false })
    expect((await (await status())({ query: { orgId: ORG } })).state).toBe('restricted')
  })
})
