// /dev-login is off in this test server (DEV_QUICK_LOGIN_ENABLED is not true).
// Production must look the same: a real 404, not the sign-in form.
import { test, expect } from '@playwright/test'

test('GET /dev-login is a 404 when dev quick login is off', async ({ request }) => {
  const res = await request.get('/dev-login')
  expect(res.status()).toBe(404)
  const body = await res.text()
  expect(body).not.toContain('Dev sign-in')
  expect(body.toLowerCase()).not.toContain('passphrase')
})

test('POST /dev-login is a 404 and does not echo the email', async ({ request }) => {
  const res = await request.post('/dev-login', {
    form: { email: 'owner@example.com', passphrase: 'not-a-real-passphrase' },
  })
  expect(res.status()).toBe(404)
  const body = await res.text()
  expect(body).not.toContain('owner@example.com')
  expect(body).not.toContain('Sign-in failed')
})

test('the normal sign-in screen does not link to dev quick login', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Email me a sign-in code' })).toBeVisible()
  expect(await page.locator('a[href*="dev-login"]').count()).toBe(0)
})
