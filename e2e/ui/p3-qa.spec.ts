// Release / Prod QA P3 regressions: sign-out teardown, approved Present Mode
// layout, and Today Needs Attention labels at 768px. Mocked UI only.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const now = '2026-12-01T12:00:00.000Z'

const approvedQuote = {
  id: 'q-ui',
  number: 1207,
  status: 'approved',
  createdAt: now,
  updatedAt: now,
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  title: 'Spring replacement',
  note: '',
  showItems: false,
  addOns: [{ id: 'ao-r', name: 'Rollers', price: 90, selected: true }],
  options: [
    {
      id: 'o1',
      tier: 'Better',
      name: 'High-Cycle',
      features: ['Quiet drive'],
      items: [{ id: 'i1', name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }],
    },
    {
      id: 'o2',
      tier: 'Good',
      name: 'Standard',
      features: ['Gets the door moving'],
      items: [{ id: 'i2', name: 'Standard Springs - Pair', qty: 1, price: 799 }],
    },
  ],
  approval: { optionId: 'o1', addOnIds: ['ao-r'], total: 1239, signedName: 'Jordan Example', at: now, via: 'device' },
}

const job = {
  id: 'j-ui',
  createdAt: now,
  updatedAt: now,
  status: 'unscheduled',
  quoteId: 'q-ui',
  customer: approvedQuote.customer,
  serviceAddress: '1 Oak St',
  description: 'Spring replacement',
  items: [{ id: 'i1', name: 'High-Cycle Springs - Pair', qty: 1, price: 1149, cost: 0 }],
  scheduledDate: '',
  arrivalWindow: '',
  assigneeId: '',
  assigneeName: '',
}

async function seedOffice(page: Page, extra: Record<string, unknown> = {}) {
  await page.addInitScript(({ m, extraRows }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company',
      phone: '469-555-0100',
      validDays: 30,
      closedDays: [0],
      nextNumber: 1208,
      nextInvoiceNumber: 1001,
      ...(extraRows.settings as object ?? {}),
    }))
    for (const [key, value] of Object.entries(extraRows)) {
      if (key === 'settings') continue
      localStorage.setItem(`qm.${m.orgId}.${m.userId}.${key}`, JSON.stringify(value))
    }
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, extraRows: extra })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

function collectPageErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (err) => { errors.push(err.message) })
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/Cannot read properties of null|reading 'orgId'|reading 'role'/i.test(text)) errors.push(text)
  })
  return errors
}

test('signing out from Settings reaches Login with no teardown TypeError', async ({ page }) => {
  const errors = collectPageErrors(page)
  await seedOffice(page)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('heading', { name: 'SquatchFlow', exact: true })).toBeVisible()
  const teardown = errors.filter((text) => /Cannot read properties of null|reading 'orgId'|reading 'role'|TypeError/i.test(text))
  expect(teardown, teardown.join('\n')).toEqual([])
})

test('approved Present Mode keeps close clearance and a full-width summary card', async ({ page }) => {
  await seedOffice(page, { quotes: [approvedQuote], jobs: [job] })
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/q/q-ui/present')
    const close = page.getByTestId('present-done')
    await expect(close).toBeVisible()
    await expect(page.locator('.approved-banner')).toBeVisible()
    await expect(page.locator('.summary-card')).toBeVisible()

    const closeBox = await close.boundingBox()
    const headline = await page.locator('.hero .headline').boundingBox()
    const header = await page.locator('.hero').boundingBox()
    expect(closeBox, `close at ${width}`).toBeTruthy()
    expect(headline, `headline at ${width}`).toBeTruthy()
    expect(closeBox!.y + closeBox!.height, `close clearance at ${width}`).toBeLessThanOrEqual(headline!.y + 0.5)
    expect(closeBox!.x + closeBox!.width, `close stays in header at ${width}`).toBeLessThanOrEqual(header!.x + header!.width + 0.5)

    const summary = await page.locator('.summary-card').boundingBox()
    const banner = await page.locator('.approved-banner').boundingBox()
    const option = await page.locator('article.opt').boundingBox()
    const addons = await page.locator('.addon-list').boundingBox()
    expect(summary, `summary at ${width}`).toBeTruthy()
    expect(banner, `banner at ${width}`).toBeTruthy()
    expect(option, `option at ${width}`).toBeTruthy()
    expect(addons, `addons at ${width}`).toBeTruthy()
    expect(Math.abs(summary!.width - option!.width), `summary vs option at ${width}`).toBeLessThanOrEqual(2)
    expect(Math.abs(summary!.width - addons!.width), `summary vs addons at ${width}`).toBeLessThanOrEqual(2)
    expect(Math.abs(summary!.width - banner!.width), `summary fills content column at ${width}`).toBeLessThanOrEqual(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }
})

test('Today Needs Attention labels wrap cleanly at 768px', async ({ page }) => {
  const quotes = [1, 2, 3].map((n) => ({
    id: `q-wait-${n}`,
    number: 1300 + n,
    status: 'sent',
    createdAt: '2026-11-01T12:00:00.000Z',
    updatedAt: '2026-11-01T12:00:00.000Z',
    lastSentAt: '2026-11-01T12:00:00.000Z',
    customer: { name: `Follow Up ${n}`, phone: '', email: '', address: '' },
    title: 'Spring replacement',
    note: '',
    showItems: false,
    addOns: [],
    options: [{ id: 'o1', name: 'Standard', features: [], items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }] }],
  }))
  const jobs = [1, 2, 3].map((n) => ({
    id: `j-open-${n}`,
    createdAt: now,
    updatedAt: now,
    status: 'unscheduled',
    customer: { name: `Open Job ${n}`, phone: '', email: '', address: '' },
    description: 'Needs a date',
    items: [],
    scheduledDate: '',
    arrivalWindow: '',
  }))
  await seedOffice(page, {
    quotes,
    jobs,
    settings: { tuneUpList: true, tuneUpIntervalMonths: 12 },
  })
  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto('/')
  await expect(page.getByTestId('attention-cards')).toBeVisible()
  const labels = page.locator('[data-testid="attention-cards"] .need-copy strong')
  await expect(labels.first()).toBeVisible()
  const metrics = await labels.evaluateAll((els) => els.map((el) => {
    const style = getComputedStyle(el)
    const line = Number.parseFloat(style.lineHeight) || 18
    return {
      text: (el.textContent || '').trim(),
      lines: Math.round(el.getBoundingClientRect().height / line),
      overflowX: el.scrollWidth - el.clientWidth,
      overflow: document.documentElement.scrollWidth - innerWidth,
    }
  }))
  expect(metrics.length).toBeGreaterThan(0)
  for (const row of metrics) {
    expect(row.overflowX, `${row.text} overflow`).toBeLessThanOrEqual(1)
    expect(row.lines, `${row.text} lines`).toBeLessThanOrEqual(2)
    expect(row.lines, `${row.text} lines`).toBeGreaterThanOrEqual(1)
  }
  expect(metrics.some((row) => /follow-up|scheduling|tune-up|waiting/.test(row.text))).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 1280, height: 900 })
  const short = page.getByTestId('attention-follow-up').locator('.need-copy strong')
  await expect(short).toBeVisible()
  const shortLines = await short.evaluate((el) => {
    const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 18
    return Math.round(el.getBoundingClientRect().height / line)
  })
  expect(shortLines).toBe(1)
})
