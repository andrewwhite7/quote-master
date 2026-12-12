import { describe, expect, it, vi } from 'vitest'
import { CARD_UNAVAILABLE, connectState, decideRoute, flagsFromAccount, keyLivemode, makeStripeForOrg, type OrgStripeRow } from '../../server/utils/stripeConnect'
import { handleCheckoutCompleted, handleConnectEvent, type EventLike, type OrgForWebhook, type RecordArgs, type WebhookDeps } from '../../server/utils/stripeWebhook'

const TEST_KEY = 'sk_test_x'
const LIVE_KEY = 'sk_live_x'
const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'
const row = (o: Partial<OrgStripeRow> = {}): Partial<OrgStripeRow> => ({
  stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_details_submitted: false,
  stripe_onboarding_complete: false, stripe_livemode: null, stripe_use_platform_account: false, ...o,
})
const ready = (o: Partial<OrgStripeRow> = {}) => row({ stripe_account_id: 'acct_1', stripe_charges_enabled: true, stripe_details_submitted: true, stripe_livemode: false, ...o })

describe('decideRoute (fail closed)', () => {
  it('refuses an org with no account and no legacy flag', () => {
    expect(decideRoute(row(), TEST_KEY)).toMatchObject({ kind: 'none' })
    expect(decideRoute(null, TEST_KEY)).toMatchObject({ kind: 'none' })
  })
  it('refuses when charges are not enabled', () => {
    expect(decideRoute(ready({ stripe_charges_enabled: false }), TEST_KEY)).toMatchObject({ kind: 'none', reason: 'charges-disabled' })
  })
  it('refuses on a livemode mismatch (test account, live key)', () => {
    expect(decideRoute(ready(), LIVE_KEY)).toMatchObject({ kind: 'none', reason: 'mode-mismatch' })
    expect(decideRoute(ready({ stripe_livemode: null }), TEST_KEY)).toMatchObject({ kind: 'none' })
  })
  it('refuses without a usable platform key', () => {
    expect(decideRoute(ready(), '')).toMatchObject({ kind: 'none' })
    expect(decideRoute(ready({ stripe_use_platform_account: true }), 'rk_live_x')).toMatchObject({ kind: 'none' })
  })
  it('connected when ready, and a connected account beats the legacy flag', () => {
    expect(decideRoute(ready(), TEST_KEY)).toEqual({ kind: 'connected', account: 'acct_1' })
    expect(decideRoute(ready({ stripe_use_platform_account: true }), TEST_KEY)).toEqual({ kind: 'connected', account: 'acct_1' })
    expect(decideRoute(ready({ stripe_livemode: true }), LIVE_KEY)).toEqual({ kind: 'connected', account: 'acct_1' })
  })
  it('legacy only with the explicit flag', () => {
    expect(decideRoute(row({ stripe_use_platform_account: true }), TEST_KEY)).toEqual({ kind: 'legacy-platform' })
  })
  it('reads the key mode', () => {
    expect(keyLivemode('sk_test_a')).toBe(false)
    expect(keyLivemode('sk_live_a')).toBe(true)
    expect(keyLivemode('rk_live_a')).toBe(true)
    expect(keyLivemode('rk_test_a')).toBe(false)
    expect(keyLivemode(' rk_test_a ')).toBe(false)
    expect(keyLivemode('pk_test_a')).toBeNull()
    expect(keyLivemode('')).toBeNull()
  })
  it('restricted keys still route legacy and connected orgs', () => {
    expect(decideRoute(row({ stripe_use_platform_account: true }), 'rk_test_abc')).toEqual({ kind: 'legacy-platform' })
    expect(decideRoute(row(), 'rk_test_abc').kind).toBe('none')
  })
})

describe('stripeForOrg', () => {
  const make = (org: Partial<OrgStripeRow> | null) => {
    const platformClient = vi.fn(() => ({ platform: true }))
    const w = makeStripeForOrg({ secretKey: () => TEST_KEY, loadOrg: async () => org, platformClient })
    return { ...w, platformClient }
  }
  it('throws 409 and never touches the platform client for a non-legacy org', async () => {
    for (const org of [row(), ready({ stripe_charges_enabled: false }), ready({ stripe_livemode: true }), null]) {
      const { stripeForOrg, platformClient } = make(org)
      await expect(stripeForOrg(ORG)).rejects.toMatchObject({ statusCode: 409, statusMessage: CARD_UNAVAILABLE })
      expect(platformClient).not.toHaveBeenCalled()
    }
  })
  it('connected org: client plus that org’s account', async () => {
    const { stripeForOrg } = make(ready())
    expect(await stripeForOrg(ORG)).toMatchObject({ stripeAccount: 'acct_1' })
  })
  it('legacy org: platform client, no account', async () => {
    const { stripeForOrg } = make(row({ stripe_use_platform_account: true }))
    expect((await stripeForOrg(ORG)).stripeAccount).toBeUndefined()
  })
})

describe('account state', () => {
  it('maps flags', () => {
    expect(connectState(row())).toBe('not_connected')
    expect(connectState(row({ stripe_account_id: 'acct_1' }))).toBe('incomplete')
    expect(connectState(row({ stripe_account_id: 'acct_1', stripe_details_submitted: true }))).toBe('restricted')
    expect(connectState(ready())).toBe('ready')
  })
  it('syncs flags from an account', () => {
    expect(flagsFromAccount({ charges_enabled: true, payouts_enabled: false, details_submitted: true }, false)).toEqual({
      stripe_charges_enabled: true, stripe_payouts_enabled: false, stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false,
    })
    expect(flagsFromAccount({ details_submitted: true }).stripe_onboarding_complete).toBe(false)
  })
})

// ---- webhooks
function harness(orgs: Record<string, OrgForWebhook>) {
  const recorded: RecordArgs[] = []
  const seen = new Set<string>()
  const updates: Array<{ orgId: string, patch: unknown }> = []
  const deps: WebhookDeps = {
    loadOrg: async (id) => orgs[id] ?? null,
    orgIdForAccount: async (a) => Object.values(orgs).find((o) => o.stripe_account_id === a)?.id ?? null,
    updateOrg: async (orgId, patch) => { updates.push({ orgId, patch }); return { error: null } },
    record: async (args) => {
      if (seen.has(args.p_event_id)) return { outcome: 'replay', error: null }
      seen.add(args.p_event_id)
      recorded.push(args)
      return { outcome: 'paid', error: null }
    },
    afterRecorded: async () => {},
    log: { info: () => {}, warn: () => {}, error: () => {} },
  }
  return { deps, recorded, updates }
}
const orgs = () => ({
  [ORG]: { id: ORG, stripe_account_id: 'acct_1', stripe_use_platform_account: false },
  [OTHER]: { id: OTHER, stripe_account_id: 'acct_2', stripe_use_platform_account: false },
})
const completed = (o: Partial<EventLike> & { session?: Record<string, unknown> } = {}): EventLike => ({
  id: o.id ?? 'evt_1', type: 'checkout.session.completed', created: 1_800_000_000, ...('account' in o ? { account: o.account } : { account: 'acct_1' }),
  data: { object: { id: 'cs_test_1', payment_status: 'paid', amount_total: 5000, currency: 'usd', payment_intent: 'pi_1', metadata: { orgId: ORG, invoiceId: 'inv1', amount: '5000' }, ...o.session } },
})

describe('connect webhook', () => {
  it('records a matching account once and replays are idempotent', async () => {
    const h = harness(orgs())
    expect(await handleConnectEvent(completed(), h.deps)).toMatchObject({ outcome: 'paid' })
    expect(await handleConnectEvent(completed(), h.deps)).toMatchObject({ outcome: 'replay' })
    expect(h.recorded).toHaveLength(1)
    expect(h.recorded[0]).toMatchObject({ p_org: ORG, p_amount: 50, p_session_id: 'cs_test_1' })
  })
  it('rejects account mismatch, missing account, and an org with no account; records nothing', async () => {
    const h = harness({ ...orgs(), [OTHER]: { id: OTHER, stripe_account_id: null, stripe_use_platform_account: false } })
    expect(await handleConnectEvent(completed({ account: 'acct_2' }), h.deps)).toMatchObject({ ignored: 'account mismatch' })
    expect(await handleConnectEvent(completed({ account: undefined }), h.deps)).toMatchObject({ ignored: 'missing evt.account' })
    expect(await handleConnectEvent(completed({ session: { metadata: { orgId: OTHER, invoiceId: 'inv1', amount: '5000' } } }), h.deps)).toMatchObject({ ignored: 'org has no connected account' })
    expect(h.recorded).toHaveLength(0)
  })
  it('rejects amount and currency mismatches', async () => {
    const h = harness(orgs())
    expect(await handleConnectEvent(completed({ session: { amount_total: 4000 } }), h.deps)).toMatchObject({ ignored: expect.stringContaining('amount') })
    expect(await handleConnectEvent(completed({ session: { currency: 'cad' } }), h.deps)).toMatchObject({ ignored: 'currency is not usd' })
    expect(h.recorded).toHaveLength(0)
  })
  it('ignores unpaid sessions', async () => {
    const h = harness(orgs())
    await handleConnectEvent(completed({ session: { payment_status: 'unpaid' } }), h.deps)
    expect(h.recorded).toHaveLength(0)
  })
  it('a database error is a 500 so Stripe retries', async () => {
    const h = harness(orgs())
    h.deps.record = async () => ({ outcome: null, error: 'db down' })
    await expect(handleConnectEvent(completed(), h.deps)).rejects.toMatchObject({ statusCode: 500 })
  })
  it('account.updated syncs flags by evt.account; unknown account is ignored', async () => {
    const h = harness(orgs())
    const upd = (account: string): EventLike => ({ id: 'evt_u', type: 'account.updated', created: 1, account, livemode: false, data: { object: { charges_enabled: true, payouts_enabled: true, details_submitted: true } } })
    await handleConnectEvent(upd('acct_2'), h.deps)
    expect(h.updates).toEqual([{ orgId: OTHER, patch: expect.objectContaining({ stripe_charges_enabled: true, stripe_onboarding_complete: true, stripe_livemode: false }) }])
    expect(await handleConnectEvent(upd('acct_nope'), h.deps)).toMatchObject({ ignored: 'unknown account' })
    expect(h.updates).toHaveLength(1)
  })
  it('account.application.deauthorized clears the flags', async () => {
    const h = harness(orgs())
    await handleConnectEvent({ id: 'evt_d', type: 'account.application.deauthorized', created: 1, account: 'acct_1', data: { object: {} } }, h.deps)
    expect(h.updates).toEqual([{ orgId: ORG, patch: { stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_onboarding_complete: false } }])
  })
})

describe('platform webhook', () => {
  it('ignores a completed session for an org that is not legacy-flagged', async () => {
    const h = harness(orgs())
    expect(await handleCheckoutCompleted(completed({ account: undefined }), 'platform', h.deps)).toMatchObject({ ignored: expect.stringContaining('not on the platform') })
    expect(h.recorded).toHaveLength(0)
  })
  it('records for a legacy-flagged org, and refuses connected-account events', async () => {
    const h = harness({ [ORG]: { id: ORG, stripe_account_id: null, stripe_use_platform_account: true } })
    expect(await handleCheckoutCompleted(completed({ account: 'acct_9' }), 'platform', h.deps)).toMatchObject({ ignored: expect.any(String) })
    expect(await handleCheckoutCompleted(completed({ account: undefined }), 'platform', h.deps)).toMatchObject({ outcome: 'paid' })
    expect(h.recorded).toHaveLength(1)
  })
})
