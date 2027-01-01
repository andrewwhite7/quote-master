// Tech job Linked invoice (#584). Mocked device data, no Supabase company.
import { test, expect, type Page } from '@playwright/test'

const assigned = {
  userId: 'tech-1', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Tess Tech',
}
const unassigned = { ...assigned, userId: 'tech-other', email: 'other@example.com', displayName: 'Other Tech' }
const now = '2026-12-01T12:00:00.000Z'
const job = {
  id: 'j-inv', createdAt: now, updatedAt: now, status: 'invoiced',
  customer: { name: 'Jordan Example', phone: '', email: '', address: '' }, serviceAddress: '1 Oak St',
  description: 'Spring replacement', items: [{ id: 'i1', name: 'Spring', qty: 1, price: 0 }],
  scheduledDate: '2026-12-30', arrivalWindow: '8–10 AM',
  assigneeId: 'tech-1', assigneeName: 'Tess Tech',
  assigneeIds: ['tech-1'], assigneeNames: ['Tess Tech'],
  invoiceId: 'inv-1',
}
const invoice = {
  id: 'inv-1', number: 1122, createdAt: now, updatedAt: now, status: 'unpaid', jobId: 'j-inv',
  customer: job.customer, serviceAddress: '1 Oak St', description: 'Spring replacement',
  items: [{ id: 'i1', name: 'Spring', qty: 1, price: 100 }], total: 100, payments: [],
}

async function seed(page: Page, membership: typeof assigned) {
  await page.addInitScript(({ m, j, inv }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([inv]))
    localStorage.setItem(`qm.${m.orgId}.team`, JSON.stringify([
      { userId: 'tech-1', name: 'Tess Tech', email: 'tech@example.com', role: 'tech' },
      { userId: 'tech-other', name: 'Other Tech', email: 'other@example.com', role: 'tech' },
    ]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, j: job, inv: invoice })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
  await page.route('**/api/invoices/charge', async (route) => {
    chargeCalls.push(route.request().postData() || '')
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ statusMessage: 'charge must not run on view' }) })
  })
}
const chargeCalls: string[] = []

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1280, height: 900 },
] as const

test('an assigned tech sees the linked invoice; an unassigned tech sees nothing', async ({ page }) => {
  test.setTimeout(90_000)
  chargeCalls.length = 0
  await seed(page, assigned)
  await page.goto('/jobs/j-inv')
  await expect(page.getByTestId('job-linked-invoice')).toContainText('INV-1122')
  expect(chargeCalls).toEqual([])
  await expect(page.getByTestId('job-linked-invoice')).toHaveAttribute('href', '/invoices/inv-1')
  await expect(page.getByText('Nothing linked yet')).toHaveCount(0)
  await page.getByTestId('job-linked-invoice').click()
  await expect(page).toHaveURL(/\/invoices\/inv-1/)
  await expect(page.getByTestId('invoice-total')).toContainText('100')
  await page.goto('/jobs/j-inv')
  await expect(page.getByTestId('job-linked-invoice')).toBeVisible()
  for (const dark of [false, true]) {
    await page.evaluate((isDark) => {
      localStorage.setItem('sf-color-mode', isDark ? 'dark' : 'light')
      document.documentElement.classList.toggle('dark', isDark)
    }, dark)
    for (const vp of VIEWPORTS) {
      await page.setViewportSize(vp)
      await expect(page.getByTestId('job-linked-invoice')).toBeVisible()
      await expect(page.getByTestId('job-linked-invoice')).toContainText('INV-1122')
    }
  }

  await seed(page, unassigned)
  await page.goto('/jobs/j-inv')
  await expect(page.getByText('Nothing linked yet')).toBeVisible()
  await expect(page.getByTestId('job-linked-invoice')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /View invoice/ })).toHaveCount(0)
})
