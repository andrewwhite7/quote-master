// Opening a page by its address (or relaunching the app) must not sit blank
// waiting on the server. Muse saw ~10s blank pages on direct links.
import { test, expect } from './fixtures'

test('a direct link draws right away even when the server is slow to confirm the sign-in', async ({ page }) => {
  await page.goto('/customers') // signed in once, so this device knows who you are
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  // Now the membership lookup takes 8 seconds.
  await page.route('**/rest/v1/members*', async (r) => { await new Promise((ok) => setTimeout(ok, 8000)); await r.continue().catch(() => {}) })
  const t = Date.now()
  await page.goto('/customers')
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible({ timeout: 3000 })
  expect(Date.now() - t).toBeLessThan(3000)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('a device whose sign-in has ended still goes to sign-in, even with a remembered membership', async ({ page, context }) => {
  await page.goto('/customers')
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  // The sign-in cookies are gone (expired, or signed out elsewhere); the remembered membership isn't.
  await context.clearCookies()
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('sb-')) localStorage.removeItem(k) })
  await page.goto('/customers')
  await expect(page).toHaveURL(/\/login/, { timeout: 10_000 })
})
