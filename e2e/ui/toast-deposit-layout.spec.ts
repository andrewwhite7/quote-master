// Toast placement and deposit description wrap (#586). Mocked owner data.
import { test, expect, type Page } from '@playwright/test'

const owner = {
  userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const now = '2026-12-28T12:00:00.000Z'
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
  { name: 'desktop', width: 1280, height: 900 },
] as const

const overlaps = (a: { x: number, y: number, width: number, height: number }, b: { x: number, y: number, width: number, height: number }) =>
  a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1 && a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1

async function seed(page: Page) {
  await page.addInitScript((m) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1123,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-dep', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: 'invoiced', invoiceId: 'inv-dep',
      customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-dep', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }],
      scheduledDate: '2026-12-28', arrivalWindow: '8–10 AM', assigneeId: '', assigneeName: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([{
      id: 'inv-dep', number: 1122, createdAt: '2026-12-28T16:28:00.000Z', updatedAt: '2026-12-28T16:28:00.000Z',
      status: 'unpaid', jobId: 'j-dep',
      customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-dep', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }], total: 240, payments: [],
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-dep', name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St', notes: '',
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

test('deposit toast stays off Remove and the deposit description wraps', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page)
  await page.goto('/invoices/inv-dep')
  await expect(page.getByRole('button', { name: 'Request deposit' })).toBeVisible()

  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      if (await page.getByRole('button', { name: 'Remove', exact: true }).count()) {
        await page.getByRole('button', { name: 'Remove', exact: true }).click()
        await expect(page.getByRole('button', { name: 'Request deposit' })).toBeVisible()
      }
      await page.getByRole('button', { name: /^(Request|Change) deposit$/ }).click()
      await page.getByRole('spinbutton', { name: 'Deposit value' }).fill('40')
      await page.getByRole('button', { name: 'Save deposit' }).click()
      const toast = page.locator('.app-toast').filter({ hasText: /Deposit saved offline/ })
      await expect(toast).toBeVisible()
      const depositRow = page.locator('.list-row', { hasText: 'Deposit requested' })
      const remove = page.getByRole('button', { name: 'Remove', exact: true })
      await expect(depositRow).toBeVisible()
      await expect(remove).toBeVisible()
      const t = (await toast.boundingBox())!
      for (const id of ['invoice-status', 'invoice-total']) {
        const box = (await page.getByTestId(id).boundingBox())!
        expect(overlaps(t, box), `${vp.name} ${dark ? 'dark' : 'light'} toast vs ${id}`).toBe(false)
      }
      const rowBox = (await depositRow.boundingBox())!
      const removeBox = (await remove.boundingBox())!
      expect(overlaps(t, rowBox), `${vp.name} ${dark ? 'dark' : 'light'} toast vs deposit row`).toBe(false)
      expect(overlaps(t, removeBox), `${vp.name} ${dark ? 'dark' : 'light'} toast vs Remove`).toBe(false)
      await remove.click({ trial: true })
      const clipped = await depositRow.locator('.dep-sub').evaluate((el) => el.scrollWidth > el.clientWidth + 1)
      expect(clipped, `${vp.name} ${dark ? 'dark' : 'light'} deposit description`).toBe(false)
      const back = page.getByRole('link', { name: 'Invoices' }).or(page.getByRole('button', { name: 'Invoices' }))
      if (await back.count()) {
        const backBox = await back.first().boundingBox()
        if (backBox) expect(overlaps(t, backBox)).toBe(false)
      }
    }
  }
})
