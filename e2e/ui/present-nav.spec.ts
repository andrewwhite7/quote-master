// Present Mode walkthrough footer: 6-option quotes must not overlap Back,
// the progress indicator, and Next at phone width. Mocked UI only.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'Sandbox Garage Doors',
  role: 'owner' as const,
  displayName: 'Owner',
}

const now = '2026-12-01T12:00:00.000Z'

const sixOptionQuote = {
  id: 'q-six',
  number: 1606,
  status: 'sent',
  createdAt: now,
  updatedAt: now,
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  title: 'Garage door rebuild',
  note: '',
  showItems: false,
  addOns: [],
  options: [
    { id: 'o1', tier: 'Ultimate', name: 'Ultimate Quiet Rebuild', badge: 'Most popular', warranty: 'Lifetime spring warranty', features: ['Quiet belt drive', 'Insulated panels'], items: [{ id: 'i1', name: 'Ultimate Quiet Rebuild', qty: 1, price: 2499 }] },
    { id: 'o2', tier: 'Best', name: 'Best Rebuild', warranty: '10-year spring warranty', features: ['High-cycle springs'], items: [{ id: 'i2', name: 'Best Rebuild', qty: 1, price: 2199 }] },
    { id: 'o3', tier: 'Better', name: 'Better Rebuild', warranty: '5-year spring warranty', features: ['Quiet rollers'], items: [{ id: 'i3', name: 'Better Rebuild', qty: 1, price: 1899 }] },
    { id: 'o4', tier: 'Good', name: 'Good Rebuild', warranty: '2-year spring warranty', features: ['Standard hardware'], items: [{ id: 'i4', name: 'Good Rebuild', qty: 1, price: 1599 }] },
    { id: 'o5', tier: 'Basic', name: 'Basic Repair', features: ['Gets the door moving'], items: [{ id: 'i5', name: 'Basic Repair', qty: 1, price: 1299 }] },
    { id: 'o6', tier: 'Tune-up', name: 'Safety Tune-up', features: ['Balance and lube'], items: [{ id: 'i6', name: 'Safety Tune-up', qty: 1, price: 299 }] },
  ],
}

async function seed(page: Page, scheme: 'light' | 'dark' = 'dark') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, q, mode }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'TrueSafe Garage Door Repair',
      phone: '469-555-0100',
      validDays: 30,
      closedDays: [0],
      nextNumber: 1607,
      nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, q: sixOptionQuote, mode: scheme })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function boxes(page: Page) {
  const back = await page.getByTestId('walk-back').boundingBox()
  const indicator = await page.getByTestId('walk-indicator').boundingBox()
  const next = await page.getByTestId('walk-next').boundingBox()
  return { back, indicator, next }
}

test('6-option Present Mode footer does not overlap at 375px', async ({ page }) => {
  await seed(page, 'dark')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/q/q-six/present')
  await expect(page.getByText('Ultimate Quiet Rebuild')).toBeVisible()
  await expect(page.getByTestId('walk-nav')).toBeVisible()
  await expect(page.getByTestId('walk-indicator')).toContainText('1 / 6')
  const taps = page.locator('.walk-nav button')
  const tapCount = await taps.count()
  for (let i = 0; i < tapCount; i++) {
    const box = await taps.nth(i).boundingBox()
    expect(box, `walk nav tap ${i}`).toBeTruthy()
    expect(box!.width, `walk nav tap width ${i}`).toBeGreaterThanOrEqual(48)
    expect(box!.height, `walk nav tap height ${i}`).toBeGreaterThanOrEqual(48)
  }

  const { back, indicator, next } = await boxes(page)
  expect(back, 'back').toBeTruthy()
  expect(indicator, 'indicator').toBeTruthy()
  expect(next, 'next').toBeTruthy()
  expect(back!.x + back!.width, 'back vs indicator').toBeLessThanOrEqual(indicator!.x + 0.5)
  expect(indicator!.x + indicator!.width, 'indicator vs next').toBeLessThanOrEqual(next!.x + 0.5)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})

test('Present Mode walk nav stays separated at 320, 375, 768, and 1280', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page, 'light')
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 812 })
    await page.goto('/q/q-six/present')
    await expect(page.getByTestId('walk-nav')).toBeVisible()
    for (let i = 0; i < 6; i++) {
      await expect(page.getByTestId('walk-indicator')).toHaveText(`${i + 1} / 6`)
      await expect(page.getByTestId('walk-next')).toHaveText(i < 5 ? /Next/ : 'Compare all')
      const { back, indicator, next } = await boxes(page)
      expect(back, `back ${width} slide ${i}`).toBeTruthy()
      expect(indicator, `indicator ${width} slide ${i}`).toBeTruthy()
      expect(next, `next ${width} slide ${i}`).toBeTruthy()
      expect(back!.x + back!.width, `back/indicator ${width} slide ${i}`).toBeLessThanOrEqual(indicator!.x + 0.5)
      expect(indicator!.x + indicator!.width, `indicator/next ${width} slide ${i}`).toBeLessThanOrEqual(next!.x + 0.5)
      expect(indicator!.x - (back!.x + back!.width), `left gap ${width}`).toBeGreaterThanOrEqual(11.5)
      expect(next!.x - (indicator!.x + indicator!.width), `right gap ${width}`).toBeGreaterThanOrEqual(11.5)
      if (i < 5) await page.getByTestId('walk-next').click()
    }
    await expect(page.getByTestId('walk-next')).toHaveText('Compare all')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }
})
