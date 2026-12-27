// Layout and calculation checks for the Full-App QA hardening bugs.
// No Supabase company is created: membership and the public quote API are stubbed.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const TERMS = 'Installation and cleanup included. Balance due on completion.'

const sharedQuote = {
  v: 1,
  n: 1221,
  d: '2026-12-01T12:00:00.000Z',
  c: { name: 'Casey Buyer', address: '1 Oak Street' },
  t: 'Spring replacement',
  note: '',
  si: false,
  o: [{
    id: 'good',
    tier: 'Good',
    name: 'Standard',
    badge: '',
    features: ['Gets the door moving'],
    items: [{ name: 'Standard Springs - Pair', qty: 1, price: 799 }],
  }],
  a: [],
  b: {
    businessName: 'UI Company',
    phone: '469-555-0100',
    email: '',
    website: '',
    license: '',
    validDays: 30,
    terms: TERMS,
    preparedBy: '',
    rating: '',
    reviewCount: '',
    presentOrder: 'high-low',
  },
}

function parseRgb(color: string) {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (!m) return null
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) }
}

function relLum({ r, g, b }: { r: number, g: number, b: number }) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!
}

function contrast(fg: string, bg: string) {
  const a = parseRgb(fg)
  const b = parseRgb(bg)
  if (!a || !b) return 0
  const L1 = relLum(a)
  const L2 = relLum(b)
  const [hi, lo] = L1 > L2 ? [L1, L2] : [L2, L1]
  return (hi + 0.05) / (lo + 0.05)
}

async function stubPublicQuote(page: Page) {
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  })
  await page.route(/supabase\.co/, (route) => route.abort())
  await page.route('**/api/public/q/**', (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        quote: sharedQuote,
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

async function seedOffice(page: Page) {
  await page.addInitScript((m) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([{
      id: 'q-sent',
      number: 1100,
      status: 'sent',
      createdAt: '2026-12-01T12:00:00.000Z',
      updatedAt: '2026-12-01T12:00:00.000Z',
      customer: { name: 'Casey Buyer', phone: '', email: '', address: '' },
      title: 'Spring replacement',
      note: '',
      showItems: false,
      addOns: [],
      options: [{ id: 'o1', tier: 'Good', name: 'Standard', features: [], items: [{ id: 'i1', name: 'Springs', qty: 1, price: 799 }] }],
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
      terms: 'Installation and cleanup included. Balance due on completion.',
    }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, membership)
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

test('customer quote terms stay readable and clear of the sticky bar', async ({ page }) => {
  await stubPublicQuote(page)
  for (const size of [{ width: 1280, height: 800 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(size)
    await page.goto('/s/abcdefghijklmnopqrst')
    await expect(page.getByText(TERMS)).toBeVisible()
    await page.locator('.fine').scrollIntoViewIfNeeded()
    const colors = await page.locator('.fine').evaluate((el) => {
      const s = getComputedStyle(el)
      return { color: s.color, background: getComputedStyle(document.body).backgroundColor }
    })
    expect(contrast(colors.color, 'rgb(255, 255, 255)'), `${size.width}px terms contrast`).toBeGreaterThanOrEqual(4.5)

    const terms = await page.locator('.fine').boundingBox()
    const bar = await page.locator('.bar').boundingBox()
    const decline = await page.getByRole('button', { name: 'Decline' }).boundingBox()
    const choose = await page.getByRole('button', { name: /Choose an option|Approve/ }).boundingBox()
    expect(terms && bar && decline && choose).toBeTruthy()
    expect(terms!.y + terms!.height, `${size.width}px terms sit above the sticky bar`).toBeLessThanOrEqual(bar!.y + 1)
    const overlaps = (a: { x: number, y: number, width: number, height: number }, b: { x: number, y: number, width: number, height: number }) =>
      a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
    expect(overlaps(terms!, decline!), `${size.width}px terms overlap Decline`).toBe(false)
    expect(overlaps(terms!, choose!), `${size.width}px terms overlap the approve button`).toBe(false)
  }
})

test('quotes list keeps search and filter after a focus refresh', async ({ page }) => {
  await seedOffice(page)
  await page.goto('/quotes')
  await expect(page.getByRole('heading', { name: 'Quotes' })).toBeVisible()
  await page.getByPlaceholder('Search name, address or quote #').fill('Casey')
  await page.getByRole('button', { name: /^sent/i }).click()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByPlaceholder('Search name, address or quote #')).toHaveValue('Casey')
  await expect(page.getByRole('button', { name: /^sent/i })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Casey Buyer')).toBeVisible()
})

test('team duplicate-invite error stays in the Add modal', async ({ page }) => {
  await seedOffice(page)
  await page.route('**/rest/v1/members**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([
      { user_id: 'ui-user', email: 'owner@example.com', display_name: 'Owner', role: 'owner', active: true },
      { user_id: 'tech-1', email: 'mike@example.com', display_name: 'Mike', role: 'tech', active: true },
    ]),
  }))
  await page.route('**/api/team/invite', (route) => route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({ statusMessage: 'mike@example.com is already on the team' }),
  }))
  await page.goto('/team')
  await expect(page.getByRole('heading', { name: 'Team' })).toBeVisible()
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByPlaceholder('mike@email.com').fill('mike@example.com')
  await page.getByRole('button', { name: 'Add to team' }).click()
  await expect(page.locator('.sheet').getByText('mike@example.com is already on the team')).toBeVisible()
  await expect(page.locator('.page').getByText('mike@example.com is already on the team')).toHaveCount(0)
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByText('mike@example.com is already on the team')).toHaveCount(0)
  await page.getByRole('button', { name: /Mike/ }).click()
  await expect(page.getByRole('heading', { name: 'Mike' })).toBeVisible()
  await expect(page.getByText('mike@example.com is already on the team')).toHaveCount(0)
})

test('spring calculator rejects negative weight and length', async ({ page }) => {
  await seedOffice(page)
  await page.goto('/spring-calculator')
  await expect(page.getByRole('heading', { name: 'Spring calculator' })).toBeVisible()
  await expect(page.getByText(/IPPT in total/)).toBeVisible()

  await page.locator('label', { hasText: 'Door weight (lb)' }).locator('input').fill('-50')
  await expect(page.getByText('Enter a door weight greater than 0.')).toBeVisible()
  await expect(page.getByText(/IPPT in total/)).toHaveCount(0)
  await expect(page.getByText(/-14\.55|-50/)).toHaveCount(0)

  await page.getByRole('button', { name: 'Measure spring' }).click()
  await page.locator('label', { hasText: 'Length (in)' }).locator('input').fill('-5')
  await expect(page.getByText('Enter a spring length greater than 0.')).toBeVisible()
  await expect(page.getByText('Torque per turn')).toHaveCount(0)
  await expect(page.getByText(/-158\.7|-545|-1091/)).toHaveCount(0)
})
