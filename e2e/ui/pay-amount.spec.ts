// Customer pay page with the invoice API stubbed. No company is created.
// A paid amount of 143.50 is the number 143.5; the receipt must still show
// two digits.
import { test, expect, type Page } from '@playwright/test'

const business = { name: 'QA Sandbox', phone: '555-0100', email: 'qa@example.com', website: '' }

function invoice(over: Record<string, unknown>) {
  return {
    invoice: {
      number: 9023,
      status: 'paid',
      createdAt: '2026-12-01T12:00:00.000Z',
      description: 'Spring tune-up',
      customer: { name: 'Sandbox Customer', address: '1 Test St' },
      items: [{ name: 'Tune-up', qty: 1, price: 143.5 }],
      total: 143.5,
      deposit: null,
      paidTotal: 143.5,
      balance: 0,
      payments: [{ amount: 143.5, at: '2026-12-02T15:00:00.000Z', method: '' }],
      paid: { method: '', amount: 143.5, at: '2026-12-02T15:00:00.000Z' },
      ...over,
    },
    business,
    canPayOnline: true,
    testMode: false,
  }
}

async function openPay(page: Page, body: unknown) {
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  })
  await page.route(/supabase\.co/, (route) => route.abort())
  await page.route('**/api/public/pay/**', (route) => {
    if (route.request().method() === 'GET' && !route.request().url().includes('/session')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    }
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' })
  })
  await page.goto('/pay/paytoken14350xxxx')
}

test('a paid receipt shows $143.50, not $143.5', async ({ page }) => {
  await openPay(page, invoice({}))
  await expect(page.getByTestId('pay-paid-amount')).toHaveText('$143.50')
  // A blank method is omitted. The amount still renders.
  await expect(page.getByTestId('pay-method')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
})

test('a part-paid balance and the pay button keep two digits', async ({ page }) => {
  await openPay(page, invoice({
    status: 'partial',
    total: 100,
    paidTotal: 50.5,
    balance: 49.5,
    payments: [{ amount: 50.5, at: '2026-12-02T15:00:00.000Z', method: 'cash' }],
    paid: null,
    items: [{ name: 'Tune-up', qty: 1, price: 100 }],
  }))
  await expect(page.getByTestId('pay-still-due')).toHaveText('$49.50')
  await expect(page.getByTestId('pay-part')).toContainText('Paid so far $50.50')
  await expect(page.getByTestId('pay-total')).toHaveText('$100')
  await expect(page.getByRole('button', { name: 'Pay $49.50' })).toBeVisible()
})
