// Owner void payment and tech view (#636). Mocked device data, no hosted writes.
import { mkdirSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'

const ARTIFACTS = '/opt/cursor/artifacts'

const owner = {
  userId: 'ui-owner', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'owner' as const, displayName: 'Owner',
}
const tech = {
  userId: 'tech-1', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company',
  role: 'tech' as const, displayName: 'Tess Tech',
}
const now = '2026-12-28T16:28:00.000Z'
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'ipad', width: 820, height: 1180 },
  { name: 'desktop', width: 1280, height: 900 },
] as const

const job = {
  id: 'j-void', createdAt: now, updatedAt: now, status: 'paid', invoiceId: 'inv-void',
  customer: { name: 'Jordan Example', phone: '2145550100', email: '', address: '123 Main St' },
  customerId: 'c-void', serviceAddress: '123 Main St, Garland, TX', description: 'Spring replacement',
  items: [{ id: 'i1', name: 'Spring replacement', qty: 1, price: 240 }],
  scheduledDate: '2026-12-28', arrivalWindow: '8–10 AM',
  assigneeId: 'tech-1', assigneeName: 'Tess Tech', assigneeIds: ['tech-1'], assigneeNames: ['Tess Tech'],
}
const invoice = {
  id: 'inv-void', number: 1122, createdAt: now, updatedAt: now, status: 'paid', jobId: 'j-void',
  customer: job.customer, customerId: 'c-void', serviceAddress: job.serviceAddress, description: job.description,
  items: job.items, total: 240,
  payments: [{ id: 'pay-cash', method: 'cash', amount: 240, at: now, by: 'ui-owner' }],
  payment: { id: 'pay-cash', method: 'cash', amount: 240, at: now, by: 'ui-owner' },
}

async function seed(page: Page, membership: typeof owner | typeof tech, inv = invoice) {
  await page.addInitScript(({ m, j, invoiceRow }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1123,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([invoiceRow]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-void', name: 'Jordan Example', phone: '2145550100', email: '', address: '123 Main St', notes: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.team`, JSON.stringify([
      { userId: 'ui-owner', name: 'Owner', email: 'owner@example.com', role: 'owner' },
      { userId: 'tech-1', name: 'Tess Tech', email: 'tech@example.com', role: 'tech' },
    ]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, j: job, invoiceRow: inv })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function scheme(page: Page, dark: boolean) {
  await page.evaluate((isDark) => {
    localStorage.setItem('sf-color-mode', isDark ? 'dark' : 'light')
    document.documentElement.classList.toggle('dark', isDark)
  }, dark)
}

test('owner voids a cash payment and the invoice returns to unpaid', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page, owner)
  await page.setViewportSize({ width: 820, height: 1180 })
  await page.goto('/invoices/inv-void')
  await expect(page.getByTestId('invoice-status')).toContainText(/Paid/i)
  await page.getByTestId('payment-menu-pay-cash').click()
  await page.getByTestId('void-payment').click()
  await page.getByRole('button', { name: 'Entered twice' }).click()
  await page.getByTestId('void-continue').click()
  const confirm = page.getByRole('dialog')
  await expect(confirm.getByRole('heading', { name: 'Void this payment?' })).toBeVisible()
  await expect(confirm.getByText('$240')).toBeVisible()
  await expect(confirm.getByText('Cash', { exact: true })).toBeVisible()
  await expect(confirm.getByText('Entered twice')).toBeVisible()
  await page.getByTestId('void-confirm').click()
  await expect(page.getByTestId('invoice-status')).toContainText(/Unpaid|Due/i)
  await expect(page.getByTestId('voided-payment')).toContainText('Voided')
  await expect(page.getByTestId('voided-payment')).toContainText('Entered twice')
  await expect(page.getByTestId('balance-row')).toContainText('240')
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeVisible()

  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      await expect(page.getByTestId('voided-payment')).toBeVisible()
      const hint = page.locator('.email-sub')
      await expect(hint).toHaveText('Add the customer’s email on the job first')
      const clipped = await hint.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
      expect(clipped, `${vp.name} ${dark ? 'dark' : 'light'} email hint clip`).toBe(false)
    }
  }
})

test('a tech sees a voided payment and cannot void', async ({ page }) => {
  test.setTimeout(90_000)
  const voided = {
    ...invoice,
    status: 'unpaid',
    payment: undefined,
    payments: [{
      id: 'pay-cash', method: 'cash', amount: 240, at: now, by: 'ui-owner',
      voidedAt: '2026-12-28T18:00:00.000Z', voidedBy: 'ui-owner', voidReason: 'Entered twice',
    }],
  }
  await seed(page, tech, voided)
  await page.goto('/invoices/inv-void')
  await expect(page.getByTestId('voided-payment')).toContainText('Voided')
  await expect(page.getByTestId('payment-menu-pay-cash')).toHaveCount(0)
  await expect(page.getByTestId('void-payment')).toHaveCount(0)
  await expect(page.getByText('Add the customer’s email on the job first')).toHaveCount(0)
  await expect(page.getByTestId('invoice-line-amount')).toBeVisible()
  await expect(page.locator('[data-testid="invoice-line-amount"]')).not.toContainText('cost')

  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      await expect(page.getByTestId('voided-payment')).toContainText('Voided')
      await expect(page.getByRole('button', { name: /Actions for/ })).toHaveCount(0)
    }
  }
})

async function expectNoSideScroll(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    const invoice = document.querySelector('.invoice-page')
    return {
      page: root.scrollWidth - root.clientWidth,
      invoice: invoice ? invoice.scrollWidth - invoice.clientWidth : 0,
    }
  })
  expect(overflow.page, `${label} page side scroll`).toBeLessThanOrEqual(1)
  expect(overflow.invoice, `${label} invoice side scroll`).toBeLessThanOrEqual(1)
}

test('void reason shows a counter and keeps a paste over 200 characters', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page, owner)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/invoices/inv-void')
  await page.getByTestId('payment-menu-pay-cash').click()
  await page.getByTestId('void-payment').click()
  await page.getByRole('button', { name: 'Other' }).click()
  const reason = page.getByRole('textbox', { name: 'Void reason' })
  await expect(page.locator('#void-reason-count')).toHaveText('0/200')
  await reason.fill('a'.repeat(200))
  await expect(page.locator('#void-reason-count')).toHaveText('200/200')
  await expect(page.getByTestId('void-continue')).toBeEnabled()
  await page.getByTestId('void-continue').click()
  await expect(page.getByRole('heading', { name: 'Void this payment?' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()

  await page.getByTestId('payment-menu-pay-cash').click()
  await page.getByTestId('void-payment').click()
  await page.getByRole('button', { name: 'Other' }).click()
  const pasted = 'b'.repeat(250)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.getByRole('textbox', { name: 'Void reason' }).click()
  await page.evaluate((text) => navigator.clipboard.writeText(text), pasted)
  await page.keyboard.press('Control+V')
  await expect(page.getByRole('textbox', { name: 'Void reason' })).toHaveValue(pasted)
  await expect(page.locator('#void-reason-count')).toHaveText('250/200')
  await expect(page.locator('#void-reason-count')).toHaveClass(/over/)
  await expect(page.getByRole('alert')).toHaveText('Keep the reason to 200 characters or fewer.')
  await expect(page.getByTestId('void-continue')).toBeDisabled()
  await expect(page.getByRole('heading', { name: 'Why void this payment?' })).toBeVisible()

  await page.getByRole('textbox', { name: 'Void reason' }).fill('c'.repeat(250))
  await expect(page.getByRole('textbox', { name: 'Void reason' })).toHaveValue('c'.repeat(250))
  await expect(page.locator('#void-reason-count')).toHaveText('250/200')
  await expect(page.getByTestId('void-continue')).toBeDisabled()

  mkdirSync(ARTIFACTS, { recursive: true })
  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      await expect(page.locator('#void-reason-count')).toHaveText('250/200')
      await expect(page.getByRole('alert')).toBeVisible()
      await expect(page.getByTestId('void-continue')).toBeDisabled()
      await page.screenshot({
        path: `${ARTIFACTS}/void-reason-${vp.name}-${dark ? 'dark' : 'light'}.png`,
        fullPage: true,
      })
    }
  }
})

test('a long void reason wraps in the timeline and payments list', async ({ page }) => {
  test.setTimeout(90_000)
  const longReason = 'R'.repeat(200)
  const voided = {
    ...invoice,
    status: 'unpaid',
    payment: undefined,
    payments: [{
      id: 'pay-cash', method: 'cash', amount: 240, at: now, by: 'ui-owner',
      voidedAt: '2026-12-28T18:00:00.000Z', voidedBy: 'ui-owner', voidReason: longReason,
    }],
  }
  await seed(page, owner, voided)
  await page.goto('/invoices/inv-void')
  await expect(page.getByTestId('invoice-timeline')).toContainText(`Payment voided — ${longReason}`)
  await expect(page.getByTestId('voided-payment')).toContainText(longReason)

  mkdirSync(ARTIFACTS, { recursive: true })
  for (const dark of [false, true]) {
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await scheme(page, dark)
      await expect(page.getByTestId('invoice-timeline')).toBeVisible()
      await page.getByTestId('invoice-timeline').scrollIntoViewIfNeeded()
      await expectNoSideScroll(page, `owner ${vp.name} ${dark ? 'dark' : 'light'}`)
      await page.screenshot({
        path: `${ARTIFACTS}/void-reason-wrap-${vp.name}-${dark ? 'dark' : 'light'}.png`,
        fullPage: false,
      })
    }
  }

  await seed(page, tech, voided)
  await page.goto('/invoices/inv-void')
  await expect(page.getByTestId('voided-payment')).toContainText(longReason)
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoSideScroll(page, 'tech phone')
})

test('card payments say they are refunded in Stripe', async ({ page }) => {
  await seed(page, owner, {
    ...invoice,
    payments: [{ id: 'pay-card', method: 'card', amount: 240, at: now, by: 'stripe', stripe: { sessionId: 'cs_test', paymentIntentId: 'pi_test' } }],
    payment: { id: 'pay-card', method: 'card', amount: 240, at: now, by: 'stripe', stripe: { sessionId: 'cs_test', paymentIntentId: 'pi_test' } },
  })
  await page.goto('/invoices/inv-void')
  await page.getByTestId('payment-menu-pay-card').click()
  await expect(page.getByText('Card payments are refunded in Stripe.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open payment in Stripe' })).toHaveAttribute('href', 'https://dashboard.stripe.com/payments/pi_test')
  await expect(page.getByTestId('void-payment')).toHaveCount(0)
})
