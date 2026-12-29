// Mocked UI for #556 and #560: job-detail arrival format, Next up wrap,
// and a voided warranty whose job was deleted. Offline, no Supabase company.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const now = '2026-12-01T12:00:00.000Z'
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad-portrait', width: 820, height: 1180 },
  { name: 'ipad-landscape', width: 1180, height: 820 },
  { name: 'desktop', width: 1440, height: 900 },
] as const

function todayKey() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function seed(page: Page, scheme: 'light' | 'dark', extra: Record<string, unknown> = {}) {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, mode, day, extra: more }) => {
    const job = {
      id: 'j-ui', createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z',
      status: 'scheduled', customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
      customerId: 'c-ui', serviceAddress: '1 Oak St', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }],
      scheduledDate: day, arrivalWindow: (more.arrivalWindow as string) || '8–10 AM',
      assigneeId: m.userId, assigneeName: 'Owner',
    }
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify(more.jobs ?? [job]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify(more.customers ?? [{
      id: 'c-ui', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St', notes: '', createdAt: '2026-12-01T12:00:00.000Z',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.warranties`, JSON.stringify(more.warranties ?? []))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1002, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, mode: scheme, day: todayKey(), extra })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

for (const scheme of ['light', 'dark'] as const) {
  for (const vp of VIEWPORTS) {
    test(`job detail and Next up use the unified arrival time (${scheme}, ${vp.name})`, async ({ page }) => {
      await seed(page, scheme)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/jobs/j-ui')
      await expect(page.getByTestId('when-card')).toContainText('8:00 AM–10:00 AM')
      await expect(page.getByTestId('when-card')).not.toContainText('8–10 AM')
      await expect(page.getByTestId('schedule-chip')).toContainText('8:00 AM–10:00 AM')
      await expect(page.getByTestId('schedule-chip')).not.toContainText('8–10 AM')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)

      await page.goto('/')
      const next = page.getByTestId('next-up')
      await expect(next).toBeVisible()
      await expect(next.getByText('8:00 AM–10:00 AM')).toBeVisible()
    })
  }
}

test('Today shows the saved customer name when the job was typed differently', async ({ page }) => {
  await seed(page, 'light', {
    jobs: [{
      id: 'j-next', createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z',
      status: 'scheduled', customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
      customerId: 'c-jordan', serviceAddress: '1 Oak St', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }],
      scheduledDate: todayKey(), arrivalWindow: '8–10 AM',
      assigneeId: membership.userId, assigneeName: 'Owner',
    }, {
      id: 'j-ui', createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z',
      status: 'scheduled', customer: { name: 'qa566 PAT MATCHSON', phone: '5550101566', email: '', address: '1 Oak St' },
      customerId: 'c-ui', serviceAddress: '1 Oak St', description: 'Cable check',
      items: [{ id: 'i2', name: 'Cables', qty: 1, price: 90 }],
      scheduledDate: todayKey(), arrivalWindow: '10–12 PM',
      assigneeId: membership.userId, assigneeName: 'Owner',
    }],
    customers: [{
      id: 'c-jordan', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St', notes: '', createdAt: '2026-12-01T12:00:00.000Z',
    }, {
      id: 'c-ui', name: 'QA566 Pat Matchson', phone: '5550101566', email: 'qa566.pat@example.com', address: '1 Oak St', notes: '', createdAt: '2026-12-01T12:00:00.000Z',
    }],
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByTestId('todays-jobs')).toContainText('QA566 Pat Matchson')
  await expect(page.getByTestId('todays-jobs')).not.toContainText('qa566 PAT MATCHSON')
})

test('Next up wraps a long free-text arrival window instead of overflowing', async ({ page }) => {
  await seed(page, 'light', { arrivalWindow: 'After the morning route, call when you are twenty minutes out from the north side' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const when = page.locator('.next-when')
  await expect(when).toBeVisible()
  const box = await when.boundingBox()
  expect(box).toBeTruthy()
  expect(box!.width).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})

test('a voided warranty whose job was deleted shows Voided, not Covered', async ({ page }) => {
  await seed(page, 'dark', {
    jobs: [],
    warranties: [{
      id: 'w_j-gone', source: 'job', jobId: 'j-gone', customerId: 'c-ui',
      customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
      serviceAddress: '1 Oak St', startDate: '2026-12-01',
      components: [{
        key: 'springs', category: 'springs', label: 'Standard Springs',
        termMonths: 24, lifetime: false, expiresAt: '2028-12-01', coverage: 'covered',
      }],
      claims: [], voidedAt: now, voidReason: 'Job deleted after a test',
      createdAt: now, updatedAt: now,
    }],
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/warranties/w_j-gone')
  await expect(page.getByText('This warranty was voided')).toBeVisible()
  await expect(page.getByText('This warranty is voided, so the parts are not covered.')).toBeVisible()
  await expect(page.getByText('The coverage still stands unless you void it.')).toHaveCount(0)
  const coverage = page.locator('.list-row', { hasText: 'Standard Springs' })
  await expect(coverage.getByText('Voided')).toBeVisible()
  await expect(coverage.getByText('Covered')).toHaveCount(0)
})
