// Self-serve onboarding (#305): signup -> wizard steps 1-4 -> Today with the
// Getting started checklist. Dev/QA only, never production. Each test makes a
// throwaway user (no team), signs up through /signup with the sign-in email
// stubbed and the real code read from Supabase's admin API, and deletes the
// company and user afterward. No real company data.
import { test, expect, admin, stubCodeEmail, submitCode } from './fixtures'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

test.use({ signedIn: false })

let userId = ''
let email = ''

test.beforeEach(async () => {
  email = `e2e-onboard-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (error) throw error
  userId = data.user.id
})

test.afterEach(async () => {
  const { data } = await admin.from('members').select('org_id').eq('user_id', userId)
  for (const m of data ?? []) await admin.from('organizations').delete().eq('id', m.org_id) // cascades
  await admin.auth.admin.deleteUser(userId)
})

// Exercise each entry point with the wizard's existing disposable accounts.
// Reuse these verifications to stay within the dev project's OTP rate limit.
async function startWizard(page: Page, entry: 'signup' | 'login' | 'confirm') {
  await stubCodeEmail(page)
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  if (entry === 'confirm') {
    await page.goto(`/confirm?token_hash=${data.properties.hashed_token}&type=magiclink&next=/customers`)
  } else if (entry === 'login') {
    await page.goto('/login')
    await page.getByLabel('Work email').fill(email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    await submitCode(page, data.properties.email_otp)
  } else {
    await page.goto('/signup')
    await page.getByTestId('signup-email').fill(email)
    await page.getByRole('button', { name: 'Email me a code' }).click()
    const code = page.getByTestId('signup-code')
    await expect(code).toBeVisible({ timeout: 15_000 })
    await code.pressSequentially(data.properties.email_otp)
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
  }
  await expect(page).toHaveURL(/\/onboarding/)
  // Choice screen first: nothing is created until they choose to set up a company.
  await expect(page.getByTestId('joining-line')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Set up your company' }).click()
}

async function step1(page: Page, name = 'E2E Garage Doors') {
  await page.getByTestId('trade-garage_doors').check()
  await page.getByTestId('biz-name').fill(name)
  await page.getByTestId('biz-phone').fill('555-0100')
  await page.getByTestId('step1-next').click()
  await expect(page.getByTestId('step-2')).toBeVisible({ timeout: 20_000 })
  await compOrg()
}

// #239 enforces billing on new orgs (bootstrap_org does not comp them). Comp this
// ephemeral test org right after creation so Finish reaches Today instead of /billing.
async function compOrg() {
  const { data: m, error } = await admin.from('members').select('org_id').eq('user_id', userId).single()
  if (error) throw error
  const { error: billingErr } = await admin
    .from('company_billing')
    .upsert({ org_id: m.org_id, comped: true }, { onConflict: 'org_id' })
  if (billingErr) throw billingErr
}

async function journey(page: Page, mobile = true) {
  await startWizard(page, 'signup')
  await expect(page.getByTestId('step-1')).toBeVisible()
  await step1(page)
  await page.getByTestId('next').click() // 2 -> 3
  await expect(page.getByTestId('step-3')).toBeVisible()
  await expect(page.getByTestId('use-starter')).toBeChecked()
  await page.getByTestId('next').click() // 3 -> 4
  await expect(page.getByTestId('step-4')).toBeVisible()
  // The e2e server runs with NUXT_PUBLIC_STRIPE_CONNECT=true (#308), so Step 4 shows the Connect
  // button; with the flag off it shows the "later" note. Either is a valid Step 4.
  await expect(page.getByTestId('connect-stripe').or(page.getByTestId('payments-later'))).toHaveCount(1)
  await expect(page.getByTestId('connect-stripe').or(page.getByTestId('payments-later'))).toBeVisible()
  await page.getByTestId('finish').click()
  await expect(page).toHaveURL('/')
  const openApp = page.getByRole('link', { name: 'Open the app' })
  if (mobile) {
    await expect(openApp).toHaveAttribute('href', 'https://open.squatchflow.com/continue')
    await page.getByRole('button', { name: 'Not now', exact: true }).click()
  }
  await expect(openApp).toHaveCount(0)
  const card = page.getByTestId('getting-started')
  await expect(card).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('gs-count')).toHaveText(/^1 of [34]$/) // company info is done; total is 4 when Stripe Connect is on
}

for (const scheme of ['light', 'dark'] as const) {
  test(`@iphone signup to Today checklist, ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await journey(page)
  })
}

test('completion and a replay produce one owner welcome', async ({ page }, testInfo) => {
  const request = page.waitForRequest('**/api/onboarding/welcome')
  await journey(page)
  const original = await request
  expect((await original.response())?.ok()).toBe(true)
  expect((await page.request.fetch(original)).ok()).toBe(true)
  const dir = 'e2e/.outbox'
  const messages = existsSync(dir) ? readdirSync(dir)
    .map(file => JSON.parse(readFileSync(`${dir}/${file}`, 'utf8')))
    .filter(mail => mail.to.includes(email) && mail.subject === 'Welcome to SquatchFlow') : []
  expect(messages).toHaveLength(1)
  await testInfo.attach('Owner welcome', { body: messages[0].text, contentType: 'text/plain' })
})

test.describe('desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 }, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0 Safari/537.36' })
  test('signup to Today checklist', async ({ page }) => {
    await journey(page, false)
  })
})

test('setting a price completes a milestone; dismissing stays gone after reload', async ({ page }) => {
  await journey(page)
  await page.goto('/pricebook')
  // Categories are collapsed until opened; searching opens every match.
  await page.getByPlaceholder('Search items').fill('Torsion Spring')
  await expect(page.getByTestId('set-price-badge').first()).toBeVisible({ timeout: 20_000 })
  await page.getByText('Torsion Spring Replacement - Pair').click()
  await page.locator('.money-in input').first().fill('250')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.goto('/')
  await expect(page.getByTestId('gs-count')).toHaveText(/^2 of [34]$/)
  await page.getByTestId('gs-dismiss').click()
  await expect(page.getByTestId('getting-started')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Today', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByTestId('getting-started')).toHaveCount(0)
})

test('/confirm opens setup without a company and refreshing resumes the same step', async ({ page }) => {
  await startWizard(page, 'confirm')
  await step1(page)
  await page.getByTestId('next').click()
  await expect(page.getByTestId('step-3')).toBeVisible()
  // Progress is saved through sync; wait until the server has it, as a second device would.
  await expect.poll(async () => {
    const { data: m } = await admin.from('members').select('org_id').eq('user_id', userId).single()
    const { data: o } = await admin.from('organizations').select('settings').eq('id', m!.org_id).single()
    return (o?.settings as { onboarding?: { step?: number } }).onboarding?.step
  }, { timeout: 20_000 }).toBe(3)
  await page.reload()
  await expect(page.getByTestId('step-3')).toBeVisible({ timeout: 20_000 })
})

test('login opens setup without a company and double-submitting creates one company', async ({ page }) => {
  await startWizard(page, 'login')
  await page.getByTestId('trade-garage_doors').check()
  await page.getByTestId('biz-name').fill('Double Tap Doors')
  await page.getByTestId('step1-next').dblclick()
  await expect(page.getByTestId('step-2')).toBeVisible({ timeout: 20_000 })
  const { data } = await admin.from('members').select('org_id').eq('user_id', userId)
  expect(data).toHaveLength(1)
})

test('a signed-out visitor is sent from the wizard to signup', async ({ page }) => {
  await page.goto('/onboarding')
  await expect(page).toHaveURL(/\/signup/)
})

test('trade step asks to choose one, and Back/Forward keeps the trade and name', async ({ page }) => {
  await startWizard(page, 'signup')
  await expect(page.getByTestId('step-1')).toBeVisible()
  await expect(page.getByTestId('step1-next')).toBeDisabled()
  await expect(page.getByTestId('choose-trade-hint')).toHaveText('Choose one to continue.')
  await page.getByTestId('trade-other').check()
  await page.getByTestId('biz-name').fill('Back Forward Co')
  await expect(page.getByTestId('choose-trade-hint')).toHaveCount(0)
  await page.goBack()
  await expect(page.getByTestId('step-0')).toBeVisible()
  await page.goForward()
  await expect(page.getByTestId('step-1')).toBeVisible()
  await expect(page.getByTestId('trade-other')).toBeChecked()
  await expect(page.getByTestId('biz-name')).toHaveValue('Back Forward Co')
})
