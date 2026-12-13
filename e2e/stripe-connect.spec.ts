// Stripe Connect (Standard): every company takes card payments into its own
// Stripe account, and a company that hasn't connected is refused (fail closed).
// The app talks to the local Stripe stand-in (e2e/fake-stripe.mjs); nothing
// reaches Stripe. Companies here are the per-worker e2e companies (qa_sandbox
// data only), never real company data.
import { randomBytes } from 'node:crypto'
import type { Browser, Page, TestInfo } from '@playwright/test'
import { test, expect, admin, createUser, signIn, customerPhone, type Team } from './fixtures'

const STRIPE = 'http://localhost:3457'
const rand = () => Math.random().toString(36).slice(2, 8)

const reset = (orgId: string) => admin.from('organizations').update({
  stripe_account_id: null, stripe_charges_enabled: false, stripe_payouts_enabled: false, stripe_details_submitted: false,
  stripe_onboarding_complete: false, stripe_livemode: null, stripe_connected_at: null, stripe_use_platform_account: false,
}).eq('id', orgId)
const orgRow = async (orgId: string) => (await admin.from('organizations').select('*').eq('id', orgId).single()).data!
const setAccount = (acct: string, q: string) => fetch(`${STRIPE}/__test/account/${acct}?${q}`, { method: 'POST' })
const READY = 'details=1&charges=1&payouts=1'

test.beforeEach(async ({ team }) => { await reset(team.orgId) })

async function connect(page: Page) {
  await page.getByTestId('stripe-button').click()
  await expect(page).toHaveURL(/localhost:3457\/onboarding\/acct_/)
  return page.url().match(/onboarding\/(acct_[a-z0-9]+)/)![1]!
}

test('Settings card: Not connected → Connect leads to Stripe → Setup incomplete → Connected and ready', async ({ page, team }) => {
  await page.goto('/settings')
  const card = page.getByTestId('stripe-card')
  await expect(page.getByRole('heading', { name: 'Online Payments (Stripe) · Owners and Admins Only' })).toBeVisible()
  await expect(card.getByTestId('stripe-badge')).toHaveText('Not connected')
  await expect(card.getByTestId('stripe-badge').locator('.i-lucide-circle-dashed')).toHaveCount(1)
  await expect(card.getByTestId('stripe-expectation')).toHaveText('Takes about 5 minutes. Have your bank and business details ready. You’ll go to Stripe to finish setup.')
  await expect(card.getByTestId('stripe-copy')).toHaveText('Connect your Stripe account so customers can pay invoices by card. Payments go straight to your bank account.')
  await expect(card.getByTestId('stripe-button')).toHaveText('Connect Stripe')
  const acct = await connect(page)
  expect((await orgRow(team.orgId)).stripe_account_id).toBe(acct)

  // Back from Stripe before finishing the form.
  await setAccount(acct, 'details=0&charges=0')
  await page.goto('/settings?stripe=return')
  await expect(page.getByText('Setup isn’t finished yet').first()).toBeVisible()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(card.getByTestId('stripe-badge')).toHaveText('Setup incomplete')
  await expect(card.getByTestId('stripe-badge').locator('.i-lucide-clock')).toHaveCount(1)
  await expect(card.getByTestId('stripe-copy')).toHaveText('Stripe needs a few more details before you can take card payments.')
  await expect(card.getByTestId('stripe-button')).toHaveText('Continue setup')

  // Finished: return refreshes the state.
  await setAccount(acct, READY)
  await page.goto('/settings?stripe=return')
  await expect(page.getByText('You’re connected').first()).toBeVisible()
  await expect(card.getByTestId('stripe-badge')).toHaveText('Connected')
  await expect(card.getByTestId('stripe-badge').locator('.i-lucide-circle-check')).toHaveCount(1)
  await expect(card.getByTestId('stripe-copy')).toHaveText('Customers can pay invoices by card. Payments go straight to your bank account.')
  const dash = card.getByTestId('stripe-button')
  await expect(dash).toHaveText('Open Stripe Dashboard')
  await expect(dash).toHaveAttribute('href', 'https://dashboard.stripe.com')
  await expect(dash).toHaveAttribute('target', '_blank')
  await expect(dash).toHaveAttribute('rel', /noopener/)
  await expect(dash).toHaveAttribute('rel', /noreferrer/)
  expect(await card.innerText()).not.toContain('acct_')
  expect(await orgRow(team.orgId)).toMatchObject({ stripe_charges_enabled: true, stripe_payouts_enabled: true, stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false })
})

test('restricted and payouts-paused show Action needed with their own copy and an Open Stripe button', async ({ page, team }) => {
  await page.goto('/settings')
  const acct = await connect(page)
  const card = page.getByTestId('stripe-card')

  await setAccount(acct, 'details=1&charges=0&payouts=0')
  await page.goto('/settings')
  await expect(card.getByTestId('stripe-badge')).toHaveText('Action needed')
  await expect(card.getByTestId('stripe-badge').locator('.i-lucide-triangle-alert')).toHaveCount(1)
  await expect(card.getByTestId('stripe-copy')).toHaveText('Stripe has paused card payments for your account. Open Stripe to see what’s needed.')
  const open = card.getByTestId('stripe-button')
  await expect(open).toHaveText('Open Stripe')
  await expect(open).toHaveAttribute('href', 'https://dashboard.stripe.com')
  await expect(open).toHaveAttribute('target', '_blank')
  await expect(open).toHaveAttribute('rel', /noopener/)

  await setAccount(acct, 'details=1&charges=1&payouts=0')
  await page.goto('/settings')
  await expect(card.getByTestId('stripe-badge')).toHaveText('Action needed')
  await expect(card.getByTestId('stripe-copy')).toHaveText('Card payments are on, but Stripe has paused payouts to your bank.')
  await expect(card.getByTestId('stripe-button')).toHaveText('Open Stripe Dashboard')
  expect(await card.innerText()).not.toMatch(/Connected|straight to your bank/)
  // Display only: card payments are still allowed.
  expect((await orgRow(team.orgId)).stripe_charges_enabled).toBe(true)
})

test('returning to / or /settings refreshes status, toasts once and keeps other params', async ({ page }) => {
  await page.goto('/settings')
  const acct = await connect(page)
  await setAccount(acct, READY)
  await page.goto('/?stripe=return')
  await expect(page.getByText('You’re connected').first()).toBeVisible()
  await expect(page).not.toHaveURL(/stripe=/)
  await setAccount(acct, 'details=0&charges=0')
  await page.goto('/settings?stripe=return&tab=x')
  await expect(page.getByText('Setup isn’t finished yet').first()).toBeVisible()
  await expect(page).toHaveURL(/tab=x/)
  await expect(page).not.toHaveURL(/stripe=/)
})

test('in the native app: badge and a web-handoff note, no Stripe action buttons', async ({ page }) => {
  // Capacitor treats a window.androidBridge as the Android shell.
  await page.addInitScript(() => { (window as unknown as Record<string, unknown>).androidBridge = {} })
  await page.goto('/settings')
  const card = page.getByTestId('stripe-card')
  await expect(card.getByTestId('stripe-badge')).toHaveText('Not connected')
  await expect(card.getByTestId('stripe-native-note')).toHaveText('Finish connecting online payments on the SquatchFlow website (app.squatchflow.com).')
  await expect(card.getByTestId('stripe-button')).toHaveCount(0)
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(card.getByRole('link')).toHaveCount(0)
})

test('Settings card: mobile and dark/light, 44px buttons, nothing overflows', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  for (const mode of ['Light', 'Dark']) {
    await page.goto('/settings')
    await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: mode }).click()
    const card = page.getByTestId('stripe-card')
    await expect(card.getByTestId('stripe-badge')).toBeVisible()
    const box = (await card.getByTestId('stripe-button').boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test('the legacy company sees the SquatchFlow-account line and can still connect', async ({ page, team }) => {
  await admin.from('organizations').update({ stripe_use_platform_account: true }).eq('id', team.orgId)
  await page.goto('/settings')
  await expect(page.getByTestId('stripe-legacy')).toHaveText('Using the SquatchFlow Stripe account for now.')
  await expect(page.getByTestId('stripe-button')).toHaveText('Connect Stripe')
})

async function techPage(browser: Browser, team: Team, info: TestInfo) {
  const tech = await createUser(team, 'tech', `tech-stripe-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await signIn(page, tech.email)
  return { page, ctx, tech }
}

test('techs do not see the card and get 403 from the endpoints', async ({ browser, team }, info) => {
  const { page, ctx, tech } = await techPage(browser, team, info)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible()
  await expect(page.getByTestId('stripe-card')).toHaveCount(0)
  // Real tech session token, same approach as links.spec.ts (the app keeps its session in cookies, not localStorage).
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  expect((await client.auth.verifyOtp({ token_hash: link!.properties.hashed_token, type: 'magiclink' })).error).toBeNull()
  const access = (await client.auth.getSession()).data.session!.access_token
  const headers = { Authorization: `Bearer ${access}` }
  expect((await page.request.post('/api/stripe/connect/onboard', { headers, data: { orgId: team.orgId } })).status()).toBe(403)
  expect((await page.request.get(`/api/stripe/connect/status?orgId=${team.orgId}`, { headers })).status()).toBe(403)
  await ctx.close()
})

// ---- a database user can never set the Stripe columns
test('an owner updating stripe_* columns through the Supabase client changes nothing', async ({ team }) => {
  const before = await orgRow(team.orgId)
  // Use a real owner session against the REST API.
  const { createClient } = await import('@supabase/supabase-js')
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: team.owner.email })
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  expect((await client.auth.verifyOtp({ token_hash: link!.properties.hashed_token, type: 'magiclink' })).error).toBeNull()
  const { error } = await client.from('organizations').update({
    stripe_account_id: 'acct_x', stripe_use_platform_account: true, stripe_charges_enabled: true, stripe_payouts_enabled: true,
    stripe_details_submitted: true, stripe_onboarding_complete: true, stripe_livemode: false, stripe_connected_at: new Date().toISOString(),
  }).eq('id', team.orgId)
  expect(error).toBeNull() // allowed to update the row; the guard just resets the columns
  const after = await orgRow(team.orgId)
  for (const k of Object.keys(before).filter((c) => c.startsWith('stripe_'))) expect(after[k], k).toEqual(before[k])
})

// ---- fail-closed checkout
async function payToken(team: Team, total: number) {
  const id = `inv-${rand()}`
  const number = 9000 + Math.floor(Math.random() * 900)
  const data = { id, number, status: 'unpaid', total, createdAt: new Date().toISOString(), description: 'Spring', customer: { name: 'Pay Test' }, items: [{ name: 'Springs', qty: 1, price: total }] }
  const { error } = await admin.from('invoices').insert({ org_id: team.orgId, id, number, data })
  if (error) throw error
  const token = randomBytes(18).toString('base64url')
  await admin.from('invoice_links').insert({ token, org_id: team.orgId, invoice_id: id })
  return { id, token }
}
const sessionsFor = async (invoiceId: string) =>
  ((await (await fetch(`${STRIPE}/__test/sessions`)).json()) as Array<{ id: string, account: string | null, metadata: { invoiceId?: string } }>)
    .filter((s) => s.metadata.invoiceId === invoiceId)

test('a company that has not connected: no Pay button, direct checkout refused, zero Stripe calls', async ({ browser, team }, info) => {
  const { id, token } = await payToken(team, 250)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const c = await customerPhone(browser, use)
  await c.goto(`/pay/${token}`)
  await expect(c.getByTestId('pay-unavailable')).toContainText('Online card payments aren’t available for this company yet. Please call')
  await expect(c.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
  const res = await c.request.post(`/api/public/pay/${token}/checkout`, { data: { amount: 250 } })
  expect(res.status()).toBe(409)
  expect(await res.text()).toContain('aren’t available for this company yet')
  expect(await sessionsFor(id)).toHaveLength(0)

  // Account made but charges not enabled yet: still refused.
  await admin.from('organizations').update({ stripe_account_id: 'acct_not_ready', stripe_charges_enabled: false, stripe_livemode: false }).eq('id', team.orgId)
  expect((await c.request.post(`/api/public/pay/${token}/checkout`, { data: { amount: 250 } })).status()).toBe(409)
  // A test account under the wrong mode is refused too.
  await admin.from('organizations').update({ stripe_charges_enabled: true, stripe_livemode: true }).eq('id', team.orgId)
  expect((await c.request.post(`/api/public/pay/${token}/checkout`, { data: { amount: 250 } })).status()).toBe(409)
  expect(await sessionsFor(id)).toHaveLength(0)
})

test('a connected, ready company: the session is created on its own account and the payment lands', async ({ page, browser, team }, info) => {
  await page.goto('/settings')
  const acct = await connect(page)
  await setAccount(acct, READY)
  await page.goto('/settings?stripe=return')
  await expect(page.getByTestId('stripe-badge')).toHaveText('Connected')

  const { id, token } = await payToken(team, 300)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const c = await customerPhone(browser, use)
  await c.goto(`/pay/${token}`)
  await c.getByRole('button', { name: 'Pay $300' }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//)
  expect((await sessionsFor(id)).map((s) => s.account)).toEqual([acct])
  await c.getByLabel('Card number').fill('4242 4242 4242 4242')
  await c.getByLabel('Expiry').fill('12 / 34')
  await c.getByLabel('CVC').fill('123')
  await c.getByRole('button', { name: 'Pay', exact: true }).click()
  await expect(c.getByRole('heading', { name: 'Paid in full' })).toBeVisible({ timeout: 15_000 })
  const inv = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', id).single()).data!
  expect(inv.data).toMatchObject({ status: 'paid', payment: { method: 'card', amount: 300 } })
})
