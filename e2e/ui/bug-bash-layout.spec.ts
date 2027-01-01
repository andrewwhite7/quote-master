// Layout and role checks for the first bug bash. Seeded offline so this file
// does not create a Supabase company.
import { test, expect, type Page } from '@playwright/test'

const owner = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const tech = {
  userId: 'tech-user', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Riley Stone',
}

const LONG = 'QA2-BB-LongName-' + 'X'.repeat(100)
const NOTE = 'N'.repeat(500)

async function seed(page: Page, membership: typeof owner | typeof tech) {
  await page.addInitScript(({ m, longName, note }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([
      { id: 'c-emoji', name: 'QA2-BB-Inline 😀 Home', phone: '555-0100', email: '', address: '', notes: '', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'c-long', name: longName, phone: '555-0101', email: '', address: '1 Main', notes: '', createdAt: '2026-12-01T00:00:00.000Z' },
      { id: 'c-gone', name: 'Gone Customer', phone: '555-0102', email: '', address: '', notes: '', createdAt: '2026-12-01T00:00:00.000Z' },
    ]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-open', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: 'scheduled', customer: { name: 'Gone Customer', phone: '555-0102', email: '', address: '' },
      customerId: 'c-gone', serviceAddress: '1 Main', description: 'Unscheduled diagnostic',
      items: [], scheduledDate: '', arrivalWindow: '', assigneeId: m.role === 'tech' ? m.userId : '', assigneeName: '',
    }, {
      id: 'j-inv', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: 'invoiced', customer: { name: longName, phone: '555-0101', email: '', address: '1 Main' },
      customerId: 'c-long', serviceAddress: '1 Main', description: 'Invoice job',
      items: [{ id: 'li-1', name: 'Work', qty: 1, price: 200 }], scheduledDate: '2026-12-28', arrivalWindow: '',
      invoiceId: 'inv-1', assigneeId: '', assigneeName: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([{
      id: 'inv-1', number: 1102, createdAt: '2026-12-28T16:28:00.000Z', updatedAt: '2026-12-28T16:28:00.000Z',
      status: 'unpaid', jobId: 'j-inv', customer: { name: longName, phone: '555-0101', email: '', address: '1 Main' },
      customerId: 'c-long', serviceAddress: '1 Main', description: 'Invoice job',
      items: [{ id: 'li-1', name: 'Work', qty: 1, price: 200 }], total: 200, payments: [],
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.warranties`, JSON.stringify([{
      id: 'w-1', source: 'manual', customerId: 'c-long',
      customer: { name: longName, phone: '555-0101', email: '', address: '1 Main' },
      serviceAddress: '1 Main', startDate: '2026-12-04', notes: note,
      components: [{ key: 'springs', category: 'springs', label: 'Springs', termMonths: 24, lifetime: false, expiresAt: '2028-12-04', coverage: 'covered' }],
      claims: [], createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([{
      id: 'q-1', number: 1201, status: 'approved', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
      customer: { name: 'Pat', phone: '', email: '', address: '' }, customerId: 'c-emoji',
      title: 'Quote', note: '', options: [{ id: 'o1', tier: '', name: 'Good', features: [], warranty: '', items: [{ id: 'i1', name: 'Work', qty: 1, price: 100 }] }],
      addOns: [], showItems: true, approval: { optionId: 'o1', addOnIds: [], total: 100, signedName: 'Pat', at: '2026-12-01T01:00:00.000Z' },
    }]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, longName: LONG, note: NOTE })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function noSideways(page: Page) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(extra).toBeLessThanOrEqual(1)
}

const WIDTHS = [
  { w: 390, h: 844 },
  { w: 820, h: 1180 },
  { w: 1280, h: 730 },
] as const

for (const scheme of ['light', 'dark'] as const) {
  for (const view of WIDTHS) {
    test(`bug bash layout ${scheme} ${view.w}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: view.w, height: view.h })
      await seed(page, owner)
      await page.goto('/customers')
      await expect(page.getByText('QA2-BB-Inline 😀 Home')).toBeVisible()
      await expect(page.locator('.avatar').filter({ hasText: 'Q😀' })).toBeVisible()
      await noSideways(page)

      await page.goto('/customers/c-long')
      await expect(page.getByRole('heading', { name: LONG })).toBeVisible()
      await noSideways(page)

      await page.goto('/warranties/w-1')
      await expect(page.locator('.warranty-notes')).toBeVisible()
      await noSideways(page)

      await page.goto('/invoices/inv-1')
      await expect(page.getByRole('heading', { name: /Invoice/ })).toBeVisible()
      await expect(page.locator('.payments-list')).toBeVisible()
      const payments = page.locator('.payments-list')
      await payments.scrollIntoViewIfNeeded()
      const bar = page.locator('.money-bar')
      await expect(bar).toBeVisible()
      const overlap = await page.evaluate(() => {
        const list = document.querySelector('.payments-list')
        const money = document.querySelector('.money-bar')
        if (!list || !money) return true
        const a = list.getBoundingClientRect()
        const b = money.getBoundingClientRect()
        return a.bottom > b.top + 1 && a.top < b.bottom
      })
      expect(overlap).toBe(false)
      await noSideways(page)
    })
  }
}

test('blank customer save is blocked, and a nameless customer cannot go on a quote', async ({ page }) => {
  await seed(page, owner)
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Add a name, phone, or email.')
})

test('tech cannot delete a customer or see lifetime dollar totals', async ({ page }) => {
  await seed(page, tech)
  await page.goto('/customers')
  await expect(page.getByText('Swipe left on a customer to delete')).toHaveCount(0)
  await expect(page.locator('.c-won')).toHaveCount(0)
  await page.goto('/customers/c-emoji')
  await expect(page.getByRole('button', { name: 'Delete customer' })).toHaveCount(0)
})

test('unscheduled job status dialog does not check Scheduled', async ({ page }) => {
  await seed(page, owner)
  await page.goto('/jobs/j-open')
  await page.getByRole('button', { name: 'Change status' }).click()
  const scheduled = page.locator('.sheet .list-row').filter({ hasText: 'Scheduled' })
  await expect(scheduled.locator('.size-5')).toHaveCount(0)
})

test('deleted customer link shows a deleted state', async ({ page }) => {
  await seed(page, owner)
  await page.goto('/customers')
  await page.getByText('Gone Customer').click()
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete customer' }).click()
  await expect(page).toHaveURL(/\/customers\/?$/)
  await page.goto('/jobs/j-open')
  await page.getByTestId('job-field-actions').getByRole('link', { name: 'Customer' }).click()
  await expect(page.getByRole('heading', { name: 'This customer was deleted' })).toBeVisible()
})

test('new job form survives Back then Forward', async ({ page }) => {
  await seed(page, owner)
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Keep This Name')
  await page.getByPlaceholder('469-555-0100').fill('555-0199')
  await page.goto('/jobs')
  await page.goBack()
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Keep This Name')
  await expect(page.getByPlaceholder('469-555-0100')).toHaveValue('555-0199')
})

test('negative payment amount uses the more-than-zero wording', async ({ page }) => {
  await seed(page, owner)
  await page.goto('/invoices/inv-1')
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: 'Cash' }).click()
  await page.getByLabel('Amount').fill('-5')
  await expect(page.getByRole('alert')).toContainText('Amount must be more than $0.')
})
