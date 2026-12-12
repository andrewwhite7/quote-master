// Stripe Connect Express. Talks to the local Stripe stand-in (e2e/fake-stripe.mjs);
// nothing reaches Stripe. Each worker's company starts "legacy-flagged"
// (stripe_use_platform_account) so payments.spec.ts keeps working; every test
// here puts it back in afterEach.
import type { Browser, Page, TestInfo } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import { test, expect, admin, createUser, signIn, type Team } from './fixtures'

const STRIPE = 'http://localhost:3457'
const rand = () => Math.random().toString(36).slice(2, 8)
const COLUMNS = ['stripe_account_id', 'stripe_charges_enabled', 'stripe_payouts_enabled', 'stripe_details_submitted', 'stripe_onboarding_complete', 'stripe_livemode', 'stripe_connected_at', 'stripe_use_platform_account'] as const

const LEGACY = { stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_details_submitted: false, stripe_onboarding_complete: false, stripe_livemode: null, stripe_connected_at: null, stripe_use_platform_account: true }
const NOT_CONNECTED = { ...LEGACY, stripe_use_platform_account: false }
const setOrg = async (orgId: string, patch: Record<string, unknown>) => { const { error } = await admin.from('organizations').update(patch).eq('id', orgId); expect(error).toBeNull() }
const orgRow = async (orgId: string) => (await admin.from('organizations').select(COLUMNS.join(',')).eq('id', orgId).single()).data as unknown as Record<string, unknown>

test.afterEach(async ({ team }) => { await setOrg(team.orgId, LEGACY) })

async function userClient(email: string) {
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { error } = await client.auth.verifyOtp({ token_hash: link!.properties.hashed_token, type: 'magiclink' })
  expect(error).toBeNull()
  return client
}
async function bearer(email: string) {
  const c = await userClient(email)
  return { Authorization: `Bearer ${(await c.auth.getSession()).data.session!.access_token}` }
}
const fakeCalls = async () => (await (await fetch(`${STRIPE}/__test/calls`)).json()) as Array<{ method: string, path: string, account: string | null }>
const fakeAccounts = async () => (await (await fetch(`${STRIPE}/__test/accounts`)).json()) as Array<{ id: string, metadata: { orgId: string } }>
const fakeAccountSet = (id: string, patch: Record<string, unknown>) => fetch(`${STRIPE}/__test/accounts/${id}`, { method: 'POST', body: JSON.stringify(patch) })
const sessionCreates = async () => (await fakeCalls()).filter((c) => c.method === 'POST' && c.path === '/v1/checkout/sessions')

async function techPage(browser: Browser, team: Team, info: TestInfo) {
  const tech = await createUser(team, 'tech', `tech-stripe-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await signIn(page, tech.email)
  return { tech, page, ctx }
}

test('an owner cannot change any stripe_* column on their own company', async ({ team }) => {
  await setOrg(team.orgId, NOT_CONNECTED)
  const owner = await userClient(team.owner.email)
  const before = await orgRow(team.orgId)
  const { error } = await owner.from('organizations').update({
    stripe_account_id: 'acct_spoofed', stripe_use_platform_account: true, stripe_charges_enabled: true, stripe_payouts_enabled: true,
    stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false, stripe_connected_at: new Date().toISOString(),
  }).eq('id', team.orgId)
  expect(error).toBeNull() // the update itself is allowed; the guarded columns are put back
  expect(await orgRow(team.orgId)).toEqual(before)
  // The same through the legacy flag alone.
  await owner.from('organizations').update({ stripe_use_platform_account: true }).eq('id', team.orgId)
  expect((await orgRow(team.orgId)).stripe_use_platform_account).toBe(false)
})

test('connect endpoints: owner only, one account for two onboard calls, booleans back', async ({ team, browser, request }, info) => {
  await setOrg(team.orgId, NOT_CONNECTED)
  const owner = await bearer(team.owner.email)
  const { tech } = await techPage(browser, team, info)
  const techAuth = await bearer(tech.email)
  const stranger = await createUser({ ...team, orgId: '' }, 'owner', `stranger-${rand()}`)
  const strangerAuth = await bearer(stranger.email)
  const body = { orgId: team.orgId }

  for (const [who, h, code] of [['tech', techAuth, 403], ['other company', strangerAuth, 403], ['signed out', {}, 401]] as const) {
    expect((await request.post('/api/stripe/connect/onboard', { data: body, headers: h })).status(), `onboard ${who}`).toBe(code)
    expect((await request.post('/api/stripe/connect/dashboard', { data: body, headers: h })).status(), `dashboard ${who}`).toBe(code)
    expect((await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: h })).status(), `status ${who}`).toBe(code)
  }
  expect((await fakeAccounts()).filter((a) => a.metadata.orgId === team.orgId)).toHaveLength(0)

  const status0 = await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: owner })
  expect(await status0.json()).toMatchObject({ state: 'not_connected', chargesEnabled: false })
  expect((await request.post('/api/stripe/connect/dashboard', { data: body, headers: owner })).status()).toBe(409)

  const [a, b] = await Promise.all([1, 2].map(() => request.post('/api/stripe/connect/onboard', { data: body, headers: owner })))
  expect(a!.status()).toBe(200)
  expect(b!.status()).toBe(200)
  const urlA = (await a!.json()) as Record<string, string>
  expect(Object.keys(urlA)).toEqual(['url']) // nothing but the link
  expect(urlA.url).toMatch(/^http:\/\/localhost:3457\/onboarding\/acct_/)
  expect((await fakeAccounts()).filter((x) => x.metadata.orgId === team.orgId)).toHaveLength(1)
  const row = await orgRow(team.orgId)
  expect(row.stripe_account_id).toMatch(/^acct_/)
  expect(row.stripe_livemode).toBe(false)

  const incomplete = await (await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: owner })).json()
  expect(incomplete).toMatchObject({ state: 'incomplete', chargesEnabled: false, detailsSubmitted: false })
  expect(JSON.stringify(incomplete)).not.toContain('acct_')

  await fakeAccountSet(row.stripe_account_id as string, { details_submitted: true })
  expect(await (await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: owner })).json()).toMatchObject({ state: 'restricted' })
  await fakeAccountSet(row.stripe_account_id as string, { details_submitted: true, charges_enabled: true, payouts_enabled: true })
  expect(await (await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: owner })).json()).toMatchObject({ state: 'ready', chargesEnabled: true, payoutsEnabled: true })
  const dash = await request.post('/api/stripe/connect/dashboard', { data: body, headers: owner })
  expect(dash.status()).toBe(200)
  expect(((await dash.json()) as { url: string }).url).toMatch(/\/express\/acct_/)
  expect((await orgRow(team.orgId)).stripe_onboarding_complete).toBe(true)
})

// ---- Settings card

const STATES = [
  { name: 'Not connected', badge: 'Not connected', copy: /Connect your Stripe account so customers can pay invoices by card\. Payments go straight to your bank account\./, button: 'Connect Stripe' },
  { name: 'Setup incomplete', badge: 'Setup incomplete', copy: /Stripe needs a few more details before you can take card payments\./, button: 'Continue setup' },
  { name: 'Connected and ready', badge: 'Connected', copy: /Customers can pay invoices by card\. Payments go straight to your bank account\./, button: 'Open Stripe Dashboard' },
] as const

async function prepare(team: Team, i: number) {
  if (i === 0) return setOrg(team.orgId, NOT_CONNECTED)
  const acct = await (await fetch(`${STRIPE}/v1/accounts`, { method: 'POST', headers: { 'Idempotency-Key': `e2e-${team.orgId}` }, body: `type=express&metadata[orgId]=${team.orgId}` })).json() as { id: string }
  await fakeAccountSet(acct.id, i === 2 ? { details_submitted: true, charges_enabled: true, payouts_enabled: true } : {})
  await setOrg(team.orgId, { ...NOT_CONNECTED, stripe_account_id: acct.id, stripe_livemode: false, stripe_details_submitted: i === 2, stripe_charges_enabled: i === 2, stripe_onboarding_complete: i === 2 })
}

for (const scheme of ['light', 'dark'] as const) {
  for (const mobile of [false, true]) {
    test(`Settings Stripe card shows all three states (${scheme}${mobile ? ', phone' : ''})`, async ({ page, team }) => {
      test.slow()
      await page.emulateMedia({ colorScheme: scheme })
      await page.addInitScript((m) => localStorage.setItem('nuxt-color-mode', m), scheme)
      if (mobile) await page.setViewportSize({ width: 390, height: 844 })
      for (const [i, st] of STATES.entries()) {
        await prepare(team, i)
        await page.goto('/settings')
        const card = page.getByTestId('stripe-card')
        await expect(card).toBeVisible()
        await expect(card.getByTestId('stripe-badge')).toHaveText(st.badge)
        await expect(card.getByTestId('stripe-copy')).toHaveText(st.copy)
        const action = card.getByRole('button', { name: st.button })
        await expect(action).toBeVisible()
        expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await expect(card).not.toContainText('acct_')
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
        if (i === 0 && !mobile && scheme === 'light') await expect(card.getByTestId('stripe-legacy')).toHaveCount(0)
        await page.screenshot({ path: `test-results/stripe-card-${scheme}${mobile ? '-phone' : ''}-${i}.png`, fullPage: false })
      }
    })
  }
}

test('Connect Stripe leads to the onboarding page; coming back refreshes the state', async ({ page, team }) => {
  await setOrg(team.orgId, NOT_CONNECTED)
  await page.goto('/settings')
  await page.getByTestId('stripe-card').getByRole('button', { name: 'Connect Stripe' }).click()
  await expect(page).toHaveURL(/localhost:3457\/onboarding\/acct_/)
  const acct = (await orgRow(team.orgId)).stripe_account_id as string
  await fakeAccountSet(acct, { details_submitted: true, charges_enabled: true, payouts_enabled: true })
  await page.goto('/settings?stripe=return')
  await expect(page.getByTestId('stripe-badge')).toHaveText('Connected')
  await expect(page.getByTestId('stripe-note')).toBeVisible()
  await expect(page).toHaveURL(/\/settings$/)
})

test('the legacy company sees the SquatchFlow-account line and can still connect', async ({ page, team }) => {
  await setOrg(team.orgId, LEGACY)
  await page.goto('/settings')
  await expect(page.getByTestId('stripe-legacy')).toHaveText('Using the SquatchFlow Stripe account for now.')
  await expect(page.getByTestId('stripe-card').getByRole('button', { name: 'Connect Stripe' })).toBeVisible()
})

test('a tech does not see the Stripe card', async ({ browser, team }, info) => {
  const { page, ctx } = await techPage(browser, team, info)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'App Version' })).toBeVisible()
  await expect(page.getByTestId('stripe-card')).toHaveCount(0)
  await expect(page.getByText('Online Payments (Stripe)')).toHaveCount(0)
  await ctx.close()
})

// ---- Checkout fails closed

async function payLinkFor(team: Team) {
  const id = `inv-${rand()}`
  const token = `e2e${rand()}${rand()}${rand()}${rand()}`
  const number = 100000 + Math.floor(Math.random() * 800000)
  const data = { id, number, status: 'unpaid', jobId: `job-${rand()}`, createdAt: new Date().toISOString(), customer: { name: 'Connect Customer', email: '', address: '' }, description: 'Spring', items: [{ name: 'Springs', qty: 1, price: 250 }], total: 250 }
  expect((await admin.from('invoices').insert({ org_id: team.orgId, id, number, data, deleted: false })).error).toBeNull()
  expect((await admin.from('invoice_links').insert({ token, org_id: team.orgId, invoice_id: id })).error).toBeNull()
  return { token, id }
}

test('an org that has not connected Stripe cannot take a card payment: no Stripe call at all', async ({ browser, request, team }, info) => {
  await setOrg(team.orgId, NOT_CONNECTED)
  const { token } = await payLinkFor(team)
  const before = (await fakeCalls()).length
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext(use)
  const c = await ctx.newPage()
  await c.goto(`/pay/${token}`)
  await expect(c.getByTestId('pay-unavailable')).toContainText('Online card payments aren’t available for this company yet. Please call')
  await expect(c.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
  const res = await request.post(`/api/public/pay/${token}/checkout`, { data: {} })
  expect(res.status()).toBe(409)
  expect(await res.text()).toContain('Online card payments aren’t available')
  // Charges disabled and a mode mismatch refuse too.
  await setOrg(team.orgId, { ...NOT_CONNECTED, stripe_account_id: 'acct_notready', stripe_livemode: false, stripe_charges_enabled: false })
  expect((await request.post(`/api/public/pay/${token}/checkout`, { data: {} })).status()).toBe(409)
  await setOrg(team.orgId, { ...NOT_CONNECTED, stripe_account_id: 'acct_notready', stripe_livemode: true, stripe_charges_enabled: true })
  expect((await request.post(`/api/public/pay/${token}/checkout`, { data: {} })).status()).toBe(409)
  expect((await fakeCalls()).length).toBe(before)
  expect(await sessionCreates()).not.toContainEqual(expect.objectContaining({ account: 'acct_notready' }))
  await ctx.close()
})

test('a connected, ready org creates the session on its own account and the Connect webhook records it', async ({ browser, request, team }, info) => {
  await setOrg(team.orgId, NOT_CONNECTED)
  const owner = await bearer(team.owner.email)
  await request.post('/api/stripe/connect/onboard', { data: { orgId: team.orgId }, headers: owner })
  const acct = (await orgRow(team.orgId)).stripe_account_id as string
  await fakeAccountSet(acct, { details_submitted: true, charges_enabled: true, payouts_enabled: true })
  await request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers: owner })
  const { token, id } = await payLinkFor(team)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext(use)
  const c = await ctx.newPage()
  await c.goto(`/pay/${token}`)
  await expect(c.getByRole('button', { name: /^Pay \$250/ })).toBeVisible()
  const res = await request.post(`/api/public/pay/${token}/checkout`, { data: {} })
  expect(res.status()).toBe(200)
  const mine = (await sessionCreates()).filter((s) => s.account === acct)
  expect(mine).toHaveLength(1)

  // The platform webhook ignores nothing here: the event goes to the Connect endpoint and names the account.
  const sessions = (await (await fetch(`${STRIPE}/__test/sessions`)).json()) as Array<{ id: string, metadata: { invoiceId?: string } }>
  const s = sessions.find((x) => x.metadata.invoiceId === id)!
  await fetch(`${STRIPE}/__test/complete/${s.id}`, { method: 'POST' })
  await expect.poll(async () => (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', id).single()).data?.data.status, { timeout: 15_000 }).toBe('paid')
  // And the customer's status check reads it from the same account.
  expect(await (await request.get(`/api/public/pay/${token}/session?id=${s.id}`)).json()).toMatchObject({ stripePaid: true })
  await ctx.close()
})
