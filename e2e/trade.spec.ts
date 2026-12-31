// Trade signup: Other hides garage tools; Garage doors stays the current starter.
// Throwaway companies on the dev project only. Never production or True Safe.
import { test, expect, admin, stubCodeEmail } from './fixtures'
import type { Page } from '@playwright/test'

test.use({ signedIn: false })

let userId = ''
let email = ''

test.beforeEach(async () => {
  email = `e2e-trade-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true })
  if (error) throw error
  userId = data.user.id
})

test.afterEach(async () => {
  const { data } = await admin.from('members').select('org_id').eq('user_id', userId)
  for (const m of data ?? []) await admin.from('organizations').delete().eq('id', m.org_id)
  await admin.auth.admin.deleteUser(userId)
})

async function signUp(page: Page) {
  await stubCodeEmail(page)
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  await page.goto('/signup')
  await page.getByTestId('signup-email').fill(email)
  await page.getByRole('button', { name: 'Email me a code' }).click()
  const code = page.getByTestId('signup-code')
  await expect(code).toBeVisible({ timeout: 15_000 })
  await code.pressSequentially(data.properties.email_otp)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page).toHaveURL(/\/onboarding/)
  await page.getByRole('button', { name: 'Set up your company' }).click()
}

async function finishWizard(page: Page, name: string, trade: 'garage_doors' | 'other') {
  await expect(page.getByTestId('trade-pick')).toBeVisible()
  await page.getByTestId(`trade-${trade}`).check()
  await page.getByTestId('biz-name').fill(name)
  await page.getByTestId('biz-phone').fill('555-0100')
  await page.getByTestId('step1-next').click()
  await expect(page.getByTestId('step-2')).toBeVisible({ timeout: 20_000 })
  const { data: m, error } = await admin.from('members').select('org_id').eq('user_id', userId).single()
  if (error) throw error
  const { error: billingErr } = await admin.from('company_billing').upsert({ org_id: m.org_id, comped: true }, { onConflict: 'org_id' })
  if (billingErr) throw billingErr
  await page.getByTestId('next').click()
  await expect(page.getByTestId('step-3')).toBeVisible()
  await page.getByTestId('next').click()
  await expect(page.getByTestId('step-4')).toBeVisible()
  await page.getByTestId('finish').click()
  await expect(page).toHaveURL('/')
  const openApp = page.getByRole('link', { name: 'Open the app' })
  if (await openApp.count()) await page.getByRole('button', { name: 'Not now', exact: true }).click()
  return m.org_id as string
}

test('signing up as Other hides the spring calculator and seeds generic templates', async ({ page }) => {
  await signUp(page)
  const orgId = await finishWizard(page, 'E2E Other Trade', 'other')
  const { data: org } = await admin.from('organizations').select('trade').eq('id', orgId).single()
  expect(org?.trade).toBe('other')
  const { data: templates } = await admin.from('templates').select('id, data').eq('org_id', orgId)
  const names = (templates ?? []).map((t) => (t.data as { name?: string }).name)
  expect(names).toEqual(expect.arrayContaining(['Service Call', 'Labor and Parts']))
  expect(names.join(' ')).not.toMatch(/Spring|Opener|Garage/i)
  await page.goto('/more')
  await expect(page.getByRole('link', { name: /Spring calculator/ })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /Due for a visit/ }).first()).toBeVisible()
  await page.goto('/spring-calculator')
  await expect(page).toHaveURL('/')
  await page.goto('/pricebook?tab=templates')
  await expect(page.getByRole('link', { name: /Service Call/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Spring Replacement/ })).toHaveCount(0)
})

test('signing up as Garage doors keeps the spring calculator and garage templates', async ({ page }) => {
  await signUp(page)
  const orgId = await finishWizard(page, 'E2E Garage Trade', 'garage_doors')
  const { data: org } = await admin.from('organizations').select('trade').eq('id', orgId).single()
  expect(org?.trade).toBe('garage_doors')
  await page.goto('/more')
  await expect(page.getByRole('link', { name: /Spring calculator/ }).first()).toBeVisible()
  await expect(page.getByRole('link', { name: /Due for a tune-up/ }).first()).toBeVisible()
  await page.goto('/pricebook?tab=templates')
  await expect(page.getByRole('link', { name: /Spring Replacement/ })).toBeVisible()
  await page.goto('/spring-calculator')
  await expect(page.getByRole('heading', { name: 'Spring calculator' })).toBeVisible()
})
