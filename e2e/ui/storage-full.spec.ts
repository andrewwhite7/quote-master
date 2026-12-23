// Storage-full toast (#187). The app is opened offline from a cached
// membership and a quote on the device, no Supabase company is created.
// IDBObjectStore.put is stubbed to throw QuotaExceededError once the page is
// ready (the lists live in IndexedDB since #208), then the quote is edited so a save runs.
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
    // The lists are committed to IndexedDB (#208): fail those writes. The first
    // load has already moved the seeded data over, before the flag is raised.
    const realPut = IDBObjectStore.prototype.put
    ;(window as unknown as { __storageFull: boolean }).__storageFull = false
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if ((window as unknown as { __storageFull: boolean }).__storageFull) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      return realPut.apply(this, args)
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
