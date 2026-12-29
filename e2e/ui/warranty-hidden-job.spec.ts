// Warranty deleted-job copy: owners see it only for a missing job they can
// see; a tech who cannot see the job gets no deleted or void suggestion.
import { test, expect, type Page } from '@playwright/test'

const owner = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const tech = {
  userId: 'tech-user', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Riley Stone',
}
const now = '2026-12-01T12:00:00.000Z'
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const

const warranty = (extra: Record<string, unknown> = {}) => ({
  id: 'w_j-src', source: 'job', jobId: 'j-src', customerId: 'c-ui',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  serviceAddress: '1 Oak St', startDate: '2026-12-01',
  components: [{
    key: 'springs', category: 'springs', label: 'Standard Springs',
    termMonths: 24, lifetime: false, expiresAt: '2028-12-01', coverage: 'covered',
  }],
  claims: [], createdAt: now, updatedAt: now, ...extra,
})

const liveJob = {
  id: 'j-src', createdAt: now, updatedAt: now, status: 'completed',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  customerId: 'c-ui', serviceAddress: '1 Oak St', description: 'Spring replacement',
  items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }],
  scheduledDate: '', arrivalWindow: '', assigneeId: 'other-tech', assigneeName: 'Other Tech',
  completedAt: now,
}

async function seed(page: Page, membership: typeof owner | typeof tech, scheme: 'light' | 'dark', jobs: unknown[], record: Record<string, unknown>) {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, mode, jobs: jobRows, record: rec }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify(jobRows))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.warranties`, JSON.stringify([rec]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-ui', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St', notes: '', createdAt: '2026-12-01T12:00:00.000Z',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1002, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, mode: scheme, jobs, record })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

for (const scheme of ['light', 'dark'] as const) {
  for (const vp of VIEWPORTS) {
    test(`owner live job shows no deleted notice (${scheme}, ${vp.name})`, async ({ page }) => {
      await seed(page, owner, scheme, [liveJob], warranty())
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/warranties/w_j-src')
      await expect(page.getByText('Standard Springs')).toBeVisible()
      await expect(page.getByTestId('job-source-note')).toHaveCount(0)
      await expect(page.getByText('The job this record came from was deleted.')).toHaveCount(0)
      await expect(page.getByText('Void this warranty')).toBeVisible()
    })

    test(`owner deleted job shows the deleted notice (${scheme}, ${vp.name})`, async ({ page }) => {
      await seed(page, owner, scheme, [], warranty())
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/warranties/w_j-src')
      await expect(page.getByTestId('job-source-note')).toContainText('The job this record came from was deleted.')
      await expect(page.getByTestId('job-source-note')).toContainText('unless you void it')
    })

    test(`tech hidden job shows no deleted or void copy (${scheme}, ${vp.name})`, async ({ page }) => {
      await seed(page, tech, scheme, [], warranty())
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/warranties/w_j-src')
      await expect(page.getByText('Standard Springs')).toBeVisible()
      await expect(page.getByTestId('job-source-note')).toHaveCount(0)
      await expect(page.getByText('The job this record came from was deleted.')).toHaveCount(0)
      await expect(page.getByText('unless you void it')).toHaveCount(0)
      await expect(page.getByText('Void this warranty')).toHaveCount(0)
    })

    test(`voided warranty with a deleted job stays voided (${scheme}, ${vp.name})`, async ({ page }) => {
      await seed(page, owner, scheme, [], warranty({ voidedAt: now, voidReason: 'Job deleted' }))
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/warranties/w_j-src')
      await expect(page.getByText('This warranty was voided')).toBeVisible()
      await expect(page.getByTestId('job-source-note')).toContainText('This warranty is voided, so the parts are not covered.')
      await expect(page.getByText('unless you void it')).toHaveCount(0)
      await expect(page.getByText('Void this warranty')).toHaveCount(0)
    })
  }
}
