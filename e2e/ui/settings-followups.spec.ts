// Settings follow-ups from the production smoke (#628). Mocked device data.
import { test, expect, type Page } from '@playwright/test'

const tech = {
  userId: 'tech-1', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Tess Tech',
}
const owner = {
  userId: 'owner-1', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1280, height: 900 },
] as const

async function seed(page: Page, membership: typeof tech | typeof owner) {
  await page.addInitScript((m) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1123,
    }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, membership)
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function scheme(page: Page, dark: boolean) {
  await page.evaluate((isDark) => {
    localStorage.setItem('sf-color-mode', isDark ? 'dark' : 'light')
    document.documentElement.classList.toggle('dark', isDark)
  }, dark)
}

test('technician settings skip billing and Stripe status calls', async ({ page }) => {
  test.setTimeout(90_000)
  const blocked: string[] = []
  page.on('request', (req) => {
    const url = req.url()
    if (url.includes('/api/billing/') || url.includes('/api/stripe/connect/status')) blocked.push(url)
  })
  await seed(page, tech)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  await expect(page.getByText('Business settings below are managed by your owner or admin.')).toBeVisible()
  expect(blocked).toEqual([])
  for (const dark of [false, true]) {
    await scheme(page, dark)
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp)
      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    }
  }
  expect(blocked).toEqual([])
})

test('owner settings open without a store sign-in error', async ({ page }) => {
  test.setTimeout(90_000)
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await seed(page, owner)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
  expect(errors.join('\n')).not.toMatch(/useStore\(\) called before sign-in/)
  for (const dark of [false, true]) {
    await scheme(page, dark)
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp)
      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible()
    }
  }
})
