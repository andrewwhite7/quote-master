// Financing application CTA on Present Mode, the customer quote, and the
// customer portal. Mocked UI only: membership and records stay on the device.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'Sandbox Garage Doors',
  role: 'owner' as const,
  displayName: 'Owner',
}

const quote = {
  id: 'q-ui',
  number: 1001,
  status: 'sent',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  title: 'Spring replacement',
  note: '',
  showItems: false,
  addOns: [],
  options: [
    {
      id: 'good',
      tier: 'Good',
      name: 'Standard',
      features: ['Gets the door moving'],
      items: [{ id: 'i1', name: 'Standard Springs - Pair', qty: 1, price: 799 }],
    },
    {
      id: 'better',
      tier: 'Better',
      name: 'High-Cycle',
      badge: 'Most popular',
      features: ['Quiet drive'],
      items: [{ id: 'i2', name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }],
    },
  ],
}

const applyUrl = 'https://apply.example.com/prequal'

const sharedQuote = {
  v: 1,
  n: 1001,
  d: '2026-12-01T12:00:00.000Z',
  c: { name: 'Jordan Example', address: '1 Oak St' },
  t: 'Spring replacement',
  note: '',
  si: false,
  o: [
    { id: 'good', tier: 'Good', name: 'Standard', badge: '', features: ['Gets the door moving'], items: [{ name: 'Standard Springs - Pair', qty: 1, price: 799 }] },
    { id: 'better', tier: 'Better', name: 'High-Cycle', badge: 'Most popular', features: ['Quiet drive'], items: [{ name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }] },
  ],
  a: [],
  b: {
    businessName: 'Sandbox Garage Doors',
    phone: '469-555-0100',
    email: '',
    website: '',
    license: '',
    validDays: 30,
    terms: 'Installation included.',
    preparedBy: '',
    rating: '',
    reviewCount: '',
    presentOrder: 'high-low',
  },
  previewMonths: 36,
  previewApr: 9.9,
}

async function seed(page: Page, settings: Record<string, unknown> = {}) {
  await page.addInitScript(({ m, q, extra }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'Sandbox Garage Doors',
      phone: '469-555-0100',
      validDays: 30,
      closedDays: [0],
      nextNumber: 1002,
      nextInvoiceNumber: 1001,
      showFinancing: true,
      financingTerm: 36,
      financingApr: 9.9,
      ...extra,
    }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, q: quote, extra: settings })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function stubPublicQuote(page: Page, extra: Record<string, unknown> = {}) {
  await page.route('**/api/public/q/**', (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        quote: { ...sharedQuote, ...extra },
        hash: 'testhash',
        approved: null,
        deposit: null,
        handoff: null,
        declined: false,
        superseded: false,
        expiresAt: '2026-12-31T00:00:00.000Z',
        expired: false,
      }),
    })
  })
}

async function stubPortal(page: Page, extra: Record<string, unknown> = {}) {
  await page.route('**/api/public/c/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      customerName: 'Jordan Example',
      business: { name: 'Sandbox Garage Doors', phone: '469-555-0100', email: '', website: '', brand: 'navy', logo: '' },
      quotes: [{ number: 1001, title: 'Spring replacement', status: 'sent', date: '2026-12-01T12:00:00.000Z', total: 799, totalHigh: 1149, viewPath: '/s/abcdefghijklmnopqrst' }],
      invoices: [],
      warranties: [],
      ...extra,
    }),
  }))
}

async function expectApply(page: Page, visible: boolean) {
  const apply = page.getByTestId('financing-apply')
  if (!visible) {
    await expect(apply).toHaveCount(0)
    return
  }
  await expect(apply).toBeVisible()
  await expect(apply).toHaveAttribute('href', applyUrl)
  await expect(apply).toHaveAttribute('target', '_blank')
  await expect(apply).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(page.getByText(/Wisetack|Hearth|Synchrony/)).toHaveCount(0)
  const box = await apply.boundingBox()
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
}

test('Present Mode and the customer quote show Apply for financing only with a safe https URL', async ({ page }) => {
  await seed(page, { financingApplicationUrl: applyUrl })
  await stubPublicQuote(page, { financingApplicationUrl: applyUrl })
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/q/q-ui/present')
  await expectApply(page, true)
  const apply = page.getByTestId('financing-apply')
  const nav = page.getByTestId('walk-nav')
  await expect(nav).toBeVisible()
  await apply.scrollIntoViewIfNeeded()
  const applyBox = await apply.boundingBox()
  const navBox = await nav.boundingBox()
  expect(applyBox && navBox && applyBox.y + applyBox.height <= navBox.y + 1, 'Apply stays above the walkthrough footer').toBeTruthy()

  await page.goto('/s/abcdefghijklmnopqrst')
  await expectApply(page, true)
})

test('Apply for financing stays hidden when financing is off or the URL is missing', async ({ page }) => {
  await seed(page, { showFinancing: false, financingApplicationUrl: applyUrl })
  await stubPublicQuote(page)
  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto('/q/q-ui/present')
  // Present Mode opens the walkthrough, which shows the option name rather than the quote title.
  await expect(page.getByRole('heading', { name: 'High-Cycle' })).toBeVisible()
  await expectApply(page, false)

  await seed(page, { financingApplicationUrl: '' })
  await page.goto('/q/q-ui/present')
  await expect(page.getByRole('heading', { name: 'High-Cycle' })).toBeVisible()
  await expectApply(page, false)
})

test('customer portal shows Apply for financing only for a safe https URL', async ({ page }) => {
  await stubPortal(page, { financingApplyUrl: applyUrl })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/c/abcdefghijklmnopqrstuv')
  await expect(page.getByText('Hi Jordan Example')).toBeVisible()
  await expectApply(page, true)

  await stubPortal(page, { financingApplyUrl: 'javascript:alert(1)' })
  await page.goto('/c/abcdefghijklmnopqrstuv')
  await expect(page.getByText('Hi Jordan Example')).toBeVisible()
  await expectApply(page, false)
})

test('settings reject a non-https financing application URL', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/settings')
  const field = page.getByTestId('financing-application-url')
  await expect(field).toBeVisible()
  await field.fill('http://apply.example.com/prequal')
  await field.blur()
  await expect(page.getByTestId('financing-application-url-error')).toContainText('https://')
  await field.fill(applyUrl)
  await field.blur()
  await expect(page.getByTestId('financing-application-url-error')).toHaveCount(0)
})
