import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { ORG_STRIPE_COLUMNS, accountColumns, connectState, requireOwnerOrAdmin as realRequire } from '../../server/utils/stripeConnect'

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
    stripe: () => ({ accounts: { create: accountsCreate, retrieve: accountsRetrieve }, accountLinks: { create: linksCreate } }),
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
      const a = linksCreate.mock.calls[0]![0] as { return_url: string, refresh_url: string }
      return [a.return_url, a.refresh_url]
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
    expect(accountsCreate.mock.calls[0]![0]).toMatchObject({ type: 'standard', country: 'US', metadata: { orgId: ORG } })
    expect(accountsCreate.mock.calls[0]![1].idempotencyKey).toMatch(new RegExp(`^connect-account:${ORG}:[0-9a-f-]{36}$`))
    expect(linksCreate.mock.calls[0]![0]).toMatchObject({
      account: 'acct_new', type: 'account_onboarding',
      return_url: 'https://dev.example.test/settings?stripe=return', refresh_url: 'https://dev.example.test/settings?stripe=refresh',
    })
    expect(Object.keys(a)).toEqual(['url'])
    expect(b.url).toBe(a.url)
    expect(JSON.stringify(a)).not.toContain('acct_')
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
