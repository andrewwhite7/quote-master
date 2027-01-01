// Layout of job notes and the empty-job invoice warning. Seeded offline so
// this file does not create a Supabase company.
import { mkdirSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

const ARTIFACTS = '/opt/cursor/artifacts'
mkdirSync(ARTIFACTS, { recursive: true })

const owner = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const tech = {
  userId: 'tech-user', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Riley Stone',
}

const LONG = `Gate code 4411. Park on the street, not the driveway. Dog is friendly but loud. ${'Bring the 234 lb springs and check the left cable. '.repeat(12)}`.trim()

async function seed(page: Page, membership: typeof owner | typeof tech, notes: string, items: unknown[] = []) {
  await page.addInitScript(({ m, notes: n, items: lines }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-notes', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: lines.length ? 'invoiced' : 'scheduled', customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-notes', serviceAddress: '123 Main St, Garland, TX', description: 'Scheduled diagnostic',
      notes: n, items: lines, scheduledDate: lines.length ? '2026-12-28' : '', arrivalWindow: lines.length ? '8–10 AM' : '',
      invoiceId: lines.length ? 'inv-notes' : undefined,
      assigneeId: m.role === 'tech' ? m.userId : '', assigneeName: m.role === 'tech' ? m.displayName : '',
    }]))
    if (lines.length) {
      localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([{
        id: 'inv-notes', number: 1102, createdAt: '2026-12-28T16:28:00.000Z', updatedAt: '2026-12-28T16:28:00.000Z',
        status: 'unpaid', jobId: 'j-notes', customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
        customerId: 'c-notes', serviceAddress: '123 Main St, Garland, TX', description: 'Scheduled diagnostic',
        items: lines, total: 0, payments: [],
      }]))
    }
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-notes', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St', notes: '',
    }]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, notes, items })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function scheme(page: Page, dark: boolean) {
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' })
  await page.evaluate((isDark) => {
    document.documentElement.classList.toggle('dark', isDark)
  }, dark)
}

const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad-portrait', width: 820, height: 1180 },
  { name: 'ipad-landscape', width: 1180, height: 820 },
  { name: 'desktop', width: 1440, height: 900 },
] as const

test('job notes and empty-item warning fit phone, iPad, and desktop in both themes', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page, owner, LONG)
  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto('/jobs/j-notes')
      await scheme(page, dark)
      await expect(page.getByTestId('job-notes')).toHaveValue(LONG)
      await expect(page.getByTestId('job-needs-items')).toBeVisible()
      await page.evaluate(() => document.fonts?.ready)
      await expect.poll(async () => page.getByTestId('job-notes').evaluate((el) => {
        const box = el as HTMLTextAreaElement
        return box.clientHeight >= box.scrollHeight - 2
      }), { message: `${dark ? 'dark' : 'light'} ${vp.name} notes height` }).toBe(true)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `${dark ? 'dark' : 'light'} ${vp.name}`).toBeLessThanOrEqual(1)
      await page.screenshot({ path: `${ARTIFACTS}/job-notes-${dark ? 'dark' : 'light'}-${vp.name}.png`, fullPage: true })
    }
  }
})

test('linked invoice timestamp stays fully visible at phone width', async ({ page }) => {
  await seed(page, owner, 'Gate code 4411', [{ id: 'i1', name: 'Diagnostic', qty: 1, price: 0 }])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/jobs/j-notes')
  const time = page.getByTestId('invoice-timeline').locator('time')
  await expect(time).toBeVisible()
  const clipped = await time.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(clipped).toBeLessThanOrEqual(1)
  await page.screenshot({ path: `${ARTIFACTS}/job-invoice-timeline-phone.png`, fullPage: true })
})

test('customer job list says Not scheduled when the job has no date', async ({ page }) => {
  await seed(page, owner, '')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/customers/c-notes')
  await expect(page.getByText('Not scheduled').first()).toBeVisible()
  await expect(page.getByText('Scheduled', { exact: true })).toHaveCount(0)
})

test('tech sees job notes and the job total', async ({ page }) => {
  await seed(page, tech, 'Gate code 4411', [{ id: 'i1', name: 'Diagnostic', qty: 1, price: 89 }])
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/jobs/j-notes')
  await expect(page.getByTestId('job-notes')).toHaveValue('Gate code 4411')
  await expect(page.getByTestId('job-total')).toContainText('$89')
  await page.screenshot({ path: `${ARTIFACTS}/job-notes-tech-phone.png`, fullPage: true })
})
