// Opening Share or copy pay link must not mark the invoice sent (#640).
import { mkdirSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

const owner = {
  userId: 'ui-owner', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const now = '2026-12-28T16:28:00.000Z'
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
  { name: 'desktop', width: 1280, height: 900 },
] as const
const ARTIFACTS = '/opt/cursor/artifacts'

const job = {
  id: 'j-pay', createdAt: now, updatedAt: now, status: 'invoiced', invoiceId: 'inv-pay',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
  customerId: 'c-pay', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
  items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }],
  scheduledDate: '2026-12-28', arrivalWindow: '8–10 AM',
  assigneeId: 'tech-1', assigneeName: 'Tess Tech', assigneeIds: ['tech-1'], assigneeNames: ['Tess Tech'],
}
const copyJob = { ...job, id: 'j-copy', invoiceId: 'inv-copy' }
const invoice = {
  id: 'inv-pay', number: 1122, createdAt: now, updatedAt: now, status: 'unpaid', jobId: 'j-pay',
  customer: job.customer, customerId: 'c-pay', serviceAddress: job.serviceAddress, description: job.description,
  items: job.items, total: 240, payments: [],
}
const copyInvoice = { ...invoice, id: 'inv-copy', number: 1123, jobId: 'j-copy' }

async function seed(page: Page) {
  await page.addInitScript(({ m, jobs, invoices }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1123,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify(jobs))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify(invoices))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-pay', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St', notes: '',
    }]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => { (window as unknown as { __shared?: ShareData }).__shared = data },
    })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: owner, jobs: [job, copyJob], invoices: [invoice, copyInvoice] })
  await page.route(/supabase\.co|stripe\.com/, (route) => {
    const url = route.request().url()
    if (url.includes('/auth/v1/')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'ui-token', token_type: 'bearer', expires_in: 3600, refresh_token: 'ui-refresh',
          user: { id: owner.userId, email: owner.email, aud: 'authenticated', role: 'authenticated' },
        }),
      })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  })
  await page.route('**/api/invoices/link', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://dev.squatchflow.com/pay/tok_ui_pay_link_01' }),
  }))
}

async function scheme(page: Page, dark: boolean) {
  await page.evaluate((isDark) => {
    localStorage.setItem('sf-color-mode', isDark ? 'dark' : 'light')
    document.documentElement.classList.toggle('dark', isDark)
  }, dark)
}

test('opening the pay link sheet does not mark the invoice sent', async ({ page }) => {
  test.setTimeout(90_000)
  mkdirSync(ARTIFACTS, { recursive: true })
  await seed(page)
  await page.goto('/invoices/inv-pay')
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  })
  await page.getByRole('button', { name: /Share or copy pay link/ }).click()
  await expect(page.getByTestId('pay-link-sheet')).toBeVisible()
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      await expect(page.getByTestId('pay-link-sheet')).toBeVisible()
      await expect(page.getByTestId('copy-pay-link')).toBeVisible()
      await expect(page.getByTestId('share-pay-link')).toBeVisible()
      const share = page.getByTestId('share-pay-link')
      await expect(share).toBeInViewport()
      await page.screenshot({
        path: `${ARTIFACTS}/pay-link-sheet-${vp.name}-${dark ? 'dark' : 'light'}.png`,
        fullPage: true,
      })
    }
  }
  await page.setViewportSize({ width: 820, height: 1180 })
  await scheme(page, false)
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('pay-link-sheet')).toHaveCount(0)
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  await expect(page.getByTestId('invoice-timeline').locator('strong')).toHaveText(['Invoiced'])

  await page.getByRole('button', { name: /Share or copy pay link/ }).click()
  await expect(page.getByTestId('pay-link-sheet')).toBeVisible()
  await page.getByTestId('share-pay-link').click()
  await expect(page.getByTestId('send-status')).toContainText('Sent by link')
  await expect(page.getByTestId('invoice-timeline').locator('strong')).toHaveText(['Invoiced', 'Sent by link'])

  await page.goto('/invoices/inv-copy')
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('button', { name: /Share or copy pay link/ }).click()
  await page.getByTestId('copy-pay-link').click()
  await expect(page.getByTestId('send-status')).toContainText('Sent by link')
})
