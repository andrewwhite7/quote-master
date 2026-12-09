// Storage-full toast (#187). The app is opened offline from a cached
// membership and a quote on the device, no Supabase company is created.
// localStorage.setItem is stubbed to throw QuotaExceededError for the app's
// own keys once the page is ready, then the quote is edited so a save runs.
import { test, expect } from '@playwright/test'

const ORG = 'ui-org'
const membership = { userId: 'ui-user', email: 'owner@example.com', orgId: ORG, orgName: 'UI Company', role: 'owner' as const, displayName: 'Owner' }
const quote = {
  id: 'q-full', number: 1001, status: 'draft',
  createdAt: '2026-12-01T12:00:00.000Z', updatedAt: '2026-12-01T12:00:00.000Z',
  customer: { name: '', phone: '', email: '', address: '' }, title: 'Spring replacement', note: '', showItems: true, addOns: [],
  options: [{ id: 'o1', tier: 'Better', name: 'Better', features: [], warranty: '', items: [{ id: 'i1', name: 'Springs', qty: 1, price: 799, cost: 100 }] }],
}
const MESSAGE = 'Phone storage is full. Keep the app open until this change uploads, or it could be lost.'

test('storage-full toast stays up, and its 44px close button dismisses it at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.addInitScript(({ membership: m, quote: q }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({ businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1002, nextInvoiceNumber: 1001 }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
    const real = Storage.prototype.setItem
    ;(window as unknown as { __storageFull: boolean }).__storageFull = false
    Storage.prototype.setItem = function (k: string, v: string) {
      if ((window as unknown as { __storageFull: boolean }).__storageFull && k.startsWith('qm.')) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      return real.call(this, k, v)
    }
  }, { membership, quote })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())

  await page.goto(`/q/${quote.id}`)
  const name = page.getByPlaceholder('Jane Smith')
  await expect(name).toBeVisible()
  await page.evaluate(() => { (window as unknown as { __storageFull: boolean }).__storageFull = true })
  await name.fill('Storage Full Pat')

  const toast = page.locator('.app-toast', { hasText: MESSAGE })
  await expect(toast).toBeVisible()
  // duration 0: still there well past the 2.4s and 10s auto-dismiss times of other toasts.
  await page.waitForTimeout(11_000)
  await expect(toast).toBeVisible()

  const close = toast.getByRole('button')
  const box = (await close.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(44)
  expect(box.height).toBeGreaterThanOrEqual(44)
  await close.click()
  await expect(toast).toBeHidden()
})
