// Owner monthly snapshot, price book unit cost, and tech My month.
// Membership and records stay on the device. Reports APIs are stubbed.
import { mkdirSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

const ARTIFACTS = '/opt/cursor/artifacts'
mkdirSync(ARTIFACTS, { recursive: true })

const owner = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const tech = {
  userId: 'tech-user',
  email: 'tech@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'tech' as const,
  displayName: 'Riley Stone',
}

const reportsPayload = {
  month: '2026-12',
  timeZone: 'UTC',
  sent: 15,
  approved: 6,
  declined: 1,
  expired: 0,
  open: 8,
  closeRate: 0.4,
  soldCount: 10,
  totalSold: 9461.99,
  averageTicket: 946.2,
  jobsDone: 8,
  paidRevenue: 7200,
  partsCost: 2100,
  grossProfit: 5100,
  jobsWithCost: 6,
  jobsForCost: 8,
  optionMix: {
    good: { count: 1, share: 0.1 },
    better: { count: 8, share: 0.8 },
    best: { count: 1, share: 0.1 },
    other: { count: 0, share: 0 },
    targets: { good: 0.15, better: 0.74, best: 0.11 },
  },
  empty: false,
  techs: [{
    techId: 'tech-a', name: 'Alex Rivera', sent: 8, approved: 4, closeRate: 0.5,
    revenue: 6200, soldCount: 6, averageTicket: 1033.33, jobsDone: 7,
    avgTimeMs: 45 * 60_000, avgTimeLabel: '45m',
  }],
}

async function seed(page: Page, membership: typeof owner | typeof tech, extra: Record<string, unknown> = {}) {
  await page.addInitScript(({ m, extraRows }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    for (const [key, value] of Object.entries(extraRows)) {
      localStorage.setItem(`qm.${m.orgId}.${m.userId}.${key}`, JSON.stringify(value))
    }
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, extraRows: extra })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

test('owner reports show the monthly snapshot on desktop and phone', async ({ page }) => {
  await seed(page, owner)
  await page.route('**/api/reports/summary**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(reportsPayload),
  }))
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/reports')
  await expect(page.getByTestId('monthly-snapshot')).toBeVisible()
  await expect(page.getByTestId('jobs-done')).toHaveText('8')
  await expect(page.getByTestId('paid-revenue')).toHaveText('$7,200')
  await expect(page.getByTestId('snapshot-ticket')).toHaveText('$946.20')
  await expect(page.getByTestId('gross-profit')).toHaveText('$5,100')
  await expect(page.getByTestId('parts-cost-note')).toHaveText('Parts cost entered on 6 of 8 jobs')
  await expect(page.getByRole('heading', { name: 'Close rate' })).toBeVisible()
  await page.screenshot({ path: `${ARTIFACTS}/reports-snapshot-desktop-1280.png`, fullPage: true })

  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.getByTestId('monthly-snapshot')).toBeVisible()
  const sideways = await page.evaluate(() => {
    const scrolling = document.scrollingElement ?? document.documentElement
    return scrolling.scrollWidth - window.innerWidth
  })
  expect(sideways).toBeLessThanOrEqual(1)
  await page.screenshot({ path: `${ARTIFACTS}/reports-snapshot-mobile-375.png`, fullPage: true })
})

test('owner price book shows the unit cost input', async ({ page }) => {
  await seed(page, owner, {
    catalog: [{
      id: 'spr-1', category: 'Springs', name: 'High-Cycle Springs - Pair',
      price: 799, cost: 120, unit: 'pair',
    }],
  })
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/pricebook')
  await page.getByRole('button', { name: /Springs/ }).click()
  await page.getByRole('button', { name: /High-Cycle Springs - Pair/ }).click()
  await expect(page.getByTestId('unit-cost')).toBeVisible()
  await expect(page.getByLabel('Unit cost')).toHaveValue('120')
  await page.screenshot({ path: `${ARTIFACTS}/pricebook-unit-cost-owner.png`, fullPage: true })
})

test('tech Today shows My month and no company revenue or profit', async ({ page }) => {
  await seed(page, tech, {
    jobs: [{
      id: 'j-tech',
      createdAt: '2026-12-01T12:00:00.000Z',
      updatedAt: '2026-12-08T12:00:00.000Z',
      status: 'completed',
      customer: { name: 'Casey Buyer', phone: '', email: '', address: '' },
      serviceAddress: '1 Oak St',
      description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Springs', qty: 1, price: 0 }],
      scheduledDate: '2026-12-08',
      arrivalWindow: '8–10 AM',
      assigneeId: 'tech-user',
      assigneeName: 'Riley Stone',
      completedAt: '2026-12-08T16:00:00.000Z',
    }],
  })
  await page.route('**/api/reports/my-month**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ month: '2026-12', timeZone: 'UTC', jobsDone: 3, invoiced: 1450 }),
  }))
  await page.route('**/api/reports/summary**', (route) => route.fulfill({
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({ statusMessage: 'Only owners and admins can view reports' }),
  }))
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  await expect(page.getByTestId('my-month')).toBeVisible()
  await expect(page.getByTestId('my-jobs-done')).toHaveText('3')
  await expect(page.getByTestId('my-invoiced')).toHaveText('$1,450')
  await expect(page.getByTestId('paid-this-month')).toHaveCount(0)
  await expect(page.getByTestId('reports-card')).toHaveCount(0)
  await expect(page.getByText('Gross profit')).toHaveCount(0)
  await expect(page.getByText('Paid revenue')).toHaveCount(0)
  await page.screenshot({ path: `${ARTIFACTS}/tech-today-my-month-375.png`, fullPage: true })

  await page.goto('/reports')
  await expect(page).toHaveURL(/\/$/)
})
