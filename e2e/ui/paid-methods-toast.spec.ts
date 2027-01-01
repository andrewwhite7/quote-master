// Final-payment toast lists every method without a reload (#624).
import { test, expect, type Page } from '@playwright/test'

const owner = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
  { name: 'desktop', width: 1280, height: 900 },
] as const

async function seed(page: Page) {
  await page.addInitScript((m) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1123,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-pay', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: 'invoiced', invoiceId: 'inv-pay',
      customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-pay', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }],
      scheduledDate: '2026-12-28', arrivalWindow: '8–10 AM', assigneeId: '', assigneeName: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([{
      id: 'inv-pay', number: 1122, createdAt: '2026-12-28T16:28:00.000Z', updatedAt: '2026-12-28T16:28:00.000Z',
      status: 'unpaid', jobId: 'j-pay',
      customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-pay', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }], total: 240, payments: [],
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-pay', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St', notes: '',
    }]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, owner)
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function scheme(page: Page, dark: boolean) {
  await page.evaluate((isDark) => {
    localStorage.setItem('sf-color-mode', isDark ? 'dark' : 'light')
    document.documentElement.classList.toggle('dark', isDark)
  }, dark)
}

async function record(page: Page, method: 'Cash' | 'Check', amount: string) {
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: method }).click()
  await page.getByLabel('Amount').fill(amount)
  await page.getByRole('button', { name: /^Record \$/ }).click()
}

test('the paid-in-full toast names every method at phone, iPad, and desktop sizes', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page)
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.goto('/invoices/inv-pay')
  await expect(page.getByTestId('invoice-total')).toBeVisible()
  await record(page, 'Cash', '100')
  await expect(page.getByTestId('balance')).toContainText('still due')
  await record(page, 'Check', '140')
  const toast = page.locator('.app-toast').filter({ hasText: /Paid in full/ })
  await expect(toast).toBeVisible()
  await expect(toast).toContainText('Cash + Check')
  await expect(page.getByTestId('paid-banner')).toContainText('Cash + Check')

  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      const banner = page.getByTestId('paid-banner')
      await expect(banner).toContainText('Paid in full')
      await expect(banner).toContainText('Cash + Check')
      const box = (await banner.boundingBox())!
      expect(box.width, `${vp.name} ${dark ? 'dark' : 'light'} banner width`).toBeLessThanOrEqual(vp.width)
      const clipped = await banner.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
      expect(clipped, `${vp.name} ${dark ? 'dark' : 'light'} banner clip`).toBe(false)
    }
  }
})
