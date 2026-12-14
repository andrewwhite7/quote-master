// Subscription gate. A company with no subscription sees the paywall. A
// covered company does not. Throwaway companies on the dev project only.
// Nothing here starts a real charge.
import type { Page } from '@playwright/test'
import { test, expect, admin, createUser, stubCodeEmail, submitCode, type Team } from './fixtures'
import { billingTableRequired, isMissingBillingTable, missingBillingTableMessage } from './billingTable'

function skipUnlessBillingTable(error: { code?: string } | null | undefined) {
  if (!error) return
  if (!isMissingBillingTable(error)) throw error
  if (billingTableRequired()) throw new Error(missingBillingTableMessage())
  test.skip(true, 'company_billing is not on this database yet')
}

async function signInTo(page: Page, email: string, url: RegExp) {
  await stubCodeEmail(page)
  await page.goto('/login')
  await page.getByPlaceholder('you@email.com').fill(email)
  await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  await submitCode(page, data.properties.email_otp)
  await expect(page).toHaveURL(url, { timeout: 20_000 })
}

test('a covered company is not sent to the paywall', async ({ page }) => {
  const probe = await admin.from('company_billing').select('org_id').limit(1)
  skipUnlessBillingTable(probe.error)
  if (probe.error) throw probe.error
  await page.goto('/')
  await expect(page).not.toHaveURL(/\/billing/)
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  await page.goto('/settings')
  await expect(page).not.toHaveURL(/\/billing/)
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  await expect(page.getByText('No payment is due.')).toBeVisible()
})

test.describe('a company without a subscription', () => {
  test.use({ signedIn: false })
  test('the owner sees Subscribe and a tech is told to ask the owner', async ({ page, browser }, testInfo) => {
    test.setTimeout(90_000)
    const cutoff = new Date(Date.now() - 3 * 3600_000).toISOString()
    const { data: stale } = await admin.from('organizations').select('id').like('name', 'E2E billing %').lt('created_at', cutoff)
    for (const o of stale ?? []) await admin.from('organizations').delete().eq('id', o.id)

    const { data: org, error } = await admin.from('organizations')
      .insert({ name: `E2E billing ${Date.now()}`, qa_sandbox: true }).select('id').single()
    if (error) throw error
    const team: Team = { orgId: org.id, owner: { id: '', email: '' }, statePath: '', users: [] }
    try {
      const { error: billingErr } = await admin.from('company_billing').upsert({
        org_id: org.id,
        comped: false,
        status: null,
        had_subscription: false,
        stripe_customer_id: null,
        stripe_subscription_id: null,
        current_period_end: null,
        trial_end: null,
        past_due_since: null,
      }, { onConflict: 'org_id' })
      if (billingErr) skipUnlessBillingTable(billingErr)
      const owner = await createUser(team, 'owner', 'bill-owner')
      const tech = await createUser(team, 'tech', 'bill-tech')

      await signInTo(page, owner.email, /\/billing/)
      await expect(page.getByTestId('paywall')).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Subscription needed' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Subscribe' })).toBeVisible()
      await expect(page.getByLabel('Have a code?')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Manage billing' })).toHaveCount(0)

      await admin.from('company_billing').update({
        status: 'unpaid',
        had_subscription: true,
        stripe_customer_id: 'cus_e2e_unpaid',
        stripe_subscription_id: 'sub_e2e_unpaid',
      }).eq('org_id', org.id)
      await page.route('**/api/billing/create-portal-session', (route) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ url: `${new URL(page.url()).origin}/billing?portal=1` }),
      }))
      await page.reload()
      await expect(page.getByRole('button', { name: 'Manage billing' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Subscribe', exact: true })).toHaveCount(0)
      const [portalRequest] = await Promise.all([
        page.waitForRequest('**/api/billing/create-portal-session'),
        page.getByRole('button', { name: 'Manage billing' }).click(),
      ])
      expect(portalRequest.postDataJSON()).toMatchObject({ orgId: org.id, returnTo: 'billing' })
      // The click sends the page to the mocked portal URL. Let that navigation
      // finish first, or the next goto() aborts it (net::ERR_ABORTED).
      await page.waitForURL(/\/billing\?portal=1/)
      await page.unroute('**/api/billing/create-portal-session')
      await page.goto('/billing')
      await expect(page.getByText('Ask your owner to renew.')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()

      const { defaultBrowserType: _b, ...contextOptions } = testInfo.project.use as Record<string, unknown>
      const ctx = await browser.newContext(contextOptions)
      try {
        const techPage = await ctx.newPage()
        await signInTo(techPage, tech.email, /\/billing/)
        await expect(techPage.getByText('Ask your owner to renew.')).toBeVisible()
        await expect(techPage.getByLabel('Have a code?')).toHaveCount(0)
        await expect(techPage.getByRole('button', { name: 'Subscribe' })).toHaveCount(0)
        await expect(techPage.getByRole('button', { name: 'Sign out' })).toBeVisible()
      } finally {
        await ctx.close()
      }
    } finally {
      await admin.from('organizations').delete().eq('id', org.id)
      for (const id of team.users) await admin.auth.admin.deleteUser(id)
    }
  })
})
