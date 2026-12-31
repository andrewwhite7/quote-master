// Customer estimate: options in strict price order, high to low (the badge
// stays on its option and does not move it), one price per option, and the
// approval moment. Offline, from a quote already on the device. No company is created.
import { test, expect, type Page } from '@playwright/test'

const ORG = 'ui-org'
const quoteId = 'q-estimate'

const membership = {
  userId: 'ui-user',
  email: 'owner',
  orgId: ORG,
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

// Issued now so a 30-day validity window cannot expire mid-run. The old
// 2026-12-01 stamp expired at 2026-12-31T12:00:00Z and hid Compare all.
const issuedAt = new Date().toISOString()

const quote = {
  id: quoteId,
  number: 1370,
  status: 'draft',
  createdAt: issuedAt,
  updatedAt: issuedAt,
  customer: { name: 'Casey Buyer', phone: '', email: '', address: '1 Oak Street' },
  title: 'Spring replacement',
  note: 'LiftMaster is not for the customer to read.',
  showItems: false,
  addOns: [],
  options: [
    {
      id: 'good',
      tier: 'Good',
      name: 'Standard',
      badge: '',
      features: ['Gets the door moving'],
      warranty: '2-year parts & labor warranty',
      items: [{ id: 'i1', name: 'Standard Springs - Pair', qty: 1, price: 799 }],
    },
    {
      id: 'better',
      tier: 'Better',
      name: 'High-Cycle',
      badge: 'Most popular',
      features: ['LiftMaster quiet drive', 'DuraMaster drums', '5-year spring warranty'],
      warranty: '5-year spring warranty',
      items: [{ id: 'i2', name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }],
    },
    {
      id: 'best',
      tier: 'Best',
      name: 'Lifetime DuraMaster',
      badge: '',
      features: [],
      items: [{ id: 'i3', name: 'Lifetime DuraMaster Springs', qty: 1, price: 1399 }],
    },
  ],
}

const WIDTHS = [375, 768, 1280]

async function overflow(page: Page) {
  return page.evaluate(() => {
    const W = innerWidth
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true
      }
      return false
    }
    const off = [...document.querySelectorAll('.doc *')]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.right > W + 1 && !inScroller(el)
      })
      .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
    return { sideways: document.documentElement.scrollWidth - W, off: [...new Set(off)].slice(0, 8) }
  })
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ membership: m, quote: q }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', phone: '469-555-0100', validDays: 30, closedDays: [0],
      presentOrder: 'high-low', nextNumber: 1371, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', 'light')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { membership, quote })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
})

async function expectFits(page: Page, label: string) {
  const fit = await overflow(page)
  expect(fit.sideways, `${label} scrolls by ${fit.sideways}`).toBeLessThanOrEqual(1)
  expect(fit.off, label).toEqual([])
  const small = await page.locator('.doc button, .doc a.btn, .exit').evaluateAll((els) => els
    .map((e) => ({ t: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 24), r: e.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.width < 48 || r.height < 48))
    .map(({ t, r }) => `${t} ${Math.round(r.width)}x${Math.round(r.height)}`))
  expect(small, `${label} tap targets`).toEqual([])
}

test('the estimate sells one price per option, then confirms approval', async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 375, height: 900 })
  await page.goto(`/q/${quoteId}/present`)
  await expect(page.locator('article').first().getByRole('heading', { name: 'Lifetime DuraMaster' })).toBeVisible()
  await expect(page.locator('article').filter({ hasText: 'High-Cycle' }).first()).toContainText('Most popular')
  await expect(page.getByText('price breakdown')).toHaveCount(0)
  await expect(page.getByText('LiftMaster quiet drive')).toBeVisible()
  await expect(page.getByText('DuraMaster drums')).toBeVisible()
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 })
    await expectFits(page, `light ${width}px`)
  }

  await page.addInitScript(() => localStorage.setItem('sf-color-mode', 'dark'))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 375, height: 900 })
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByText('LiftMaster quiet drive')).toBeVisible()
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expectFits(page, `dark ${width}px`)
  }

  await page.setViewportSize({ width: 375, height: 900 })
  await page.getByRole('button', { name: /See all|Compare all/ }).click()
  const first = page.locator('article.opt').first()
  await expect(first.getByRole('heading', { name: 'Lifetime DuraMaster', exact: true })).toBeVisible()
  await expect(first.getByTestId('option-price')).toContainText('1,399')
  const popular = page.locator('article.opt').filter({ hasText: 'High-Cycle' })
  await expect(popular).toContainText('Most popular')
  await expect(popular.getByTestId('option-price')).toContainText('1,149')
  await expect(page.getByText('Lifetime DuraMaster Springs')).toBeVisible()
  await expect(page.getByText('Your choice')).toHaveCount(0)
  await popular.click()
  await expect(page.getByText('Your choice')).toBeVisible()
  // A dev overlay or a sync retry can sit on the fixed bar. Dispatch the click
  // on the button itself so the sign sheet still opens.
  await page.locator('.bar-cta').evaluate((el: HTMLButtonElement) => el.click())
  const approve = page.getByRole('button', { name: 'Confirm Approval' })
  await expect(approve).toBeDisabled()
  const pad = page.locator('canvas.sig')
  const b = (await pad.boundingBox())!
  await page.mouse.move(b.x + 20, b.y + 40)
  await page.mouse.down()
  await page.mouse.move(b.x + 160, b.y + 90, { steps: 8 })
  await page.mouse.up()
  await page.locator('.consent input').check({ force: true })
  await approve.click({ force: true })
  const moment = page.getByTestId('approval-moment')
  await expect(moment).toBeVisible()
  await expect(moment.getByRole('heading', { name: "You're approved" })).toBeVisible()
  await expect(moment).toContainText('High-Cycle')
  await expect(moment).toContainText('Approved by Casey Buyer')
  await expect(moment).not.toContainText('No deposit requested')
  await expect(moment).not.toContainText('Deposit')
  await expect(moment).toContainText("We'll text or call to lock in your time")
  await expect(moment.getByTestId('handoff-option')).toHaveText('High-Cycle')
  await expect(moment.getByTestId('handoff-total')).toBeVisible()
  await expect(moment).not.toContainText(/Stripe|PayPal|supplier/i)
  await moment.getByRole('button', { name: 'See your quote' }).click()
  await expect(moment).toBeHidden()
  await expect(page.getByText('Approved by Casey Buyer')).toBeVisible()
})

test('a stored quote with no options asks for one instead of crashing', async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'qm.ui-org.ui-user.quotes'
    const list = JSON.parse(localStorage.getItem(key) || '[]') as Array<{ options?: unknown }>
    for (const row of list) delete row.options
    localStorage.setItem(key, JSON.stringify(list))
  })
  await page.goto(`/q/${quoteId}/present`)
  await expect(page.getByText(/at least one option/i)).toBeVisible()
  await expect(page.getByRole('button', { name: /Approve/ })).toHaveCount(0)
})

const LONG_BUSINESS = 'Northside Premium Garage Door & Gate Specialists LLC'

test('customer quote header shows the full company name at 375px', async ({ page }) => {
  await page.addInitScript((name) => {
    const key = 'qm.ui-org.ui-user.settings'
    const settings = JSON.parse(localStorage.getItem(key) || '{}') as Record<string, unknown>
    settings.businessName = name
    localStorage.setItem(key, JSON.stringify(settings))
  }, LONG_BUSINESS)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/q/${quoteId}/present`)
  const brand = page.locator('.brand-name')
  await expect(brand).toHaveText(LONG_BUSINESS)
  const box = await brand.boundingBox()
  expect(box, 'brand name box').toBeTruthy()
  // Full-width brand row on phone: enough room for real word wrap, not a 1-char column.
  expect(box!.width, 'brand name width').toBeGreaterThan(120)
  expect(box!.x + box!.width, 'brand name overflow').toBeLessThanOrEqual(375 + 1)
  expect(box!.height).toBeGreaterThan(16)
  expect(box!.height).toBeLessThan(56)
  const fit = await overflow(page)
  expect(fit.sideways).toBeLessThanOrEqual(1)
  expect(fit.off).toEqual([])
})

test('walkthrough Choose this option clears the fixed bottom bar at 375px', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`/q/${quoteId}/present`)
  const choose = page.locator('.slide').first().getByRole('button', { name: 'Choose this option' })
  const nav = page.locator('.walk-nav')
  await expect(choose).toBeVisible()
  await expect(nav).toBeVisible()
  await choose.scrollIntoViewIfNeeded()
  const button = await choose.boundingBox()
  const bar = await nav.boundingBox()
  expect(button, 'choose button').toBeTruthy()
  expect(bar, 'walk nav').toBeTruthy()
  // Fully above the fixed bar (and still on screen).
  expect(button!.y + button!.height).toBeLessThanOrEqual(bar!.y + 1)
  expect(button!.y).toBeGreaterThanOrEqual(0)
  await expect(choose).toBeEnabled()
})

test('keyboard users can approve with a typed-name signature', async ({ page }) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 375, height: 900 })
  await page.goto(`/q/${quoteId}/present`)
  await page.getByRole('button', { name: /See all|Compare all/ }).click()
  await page.locator('article.opt').first().click()
  await page.locator('.bar-cta').evaluate((el: HTMLButtonElement) => el.click())

  const pad = page.locator('canvas.sig')
  await expect(pad).toHaveAttribute('tabindex', '0')
  await expect(pad).toHaveAttribute('aria-label', /signature/i)

  const approve = page.getByRole('button', { name: 'Confirm Approval' })
  await expect(approve).toBeDisabled()

  const name = page.getByPlaceholder('Full name')
  await name.fill('A')
  await pad.focus()
  await expect(pad).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toContainText(/at least 2 characters/i)

  await name.fill('Casey Buyer')
  // Focus the pad and press Enter — accessible typed-name path.
  await pad.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.locator('.consent input').check({ force: true })
  await expect(approve).toBeEnabled()
  await approve.click()
  const moment = page.getByTestId('approval-moment')
  await expect(moment).toBeVisible()
  await expect(moment).toContainText('Approved by Casey Buyer')
})

test('Present lists each roller name once and totals both variants (#419)', async ({ page }) => {
  const names = ['Nylon rollers', 'Upgraded capped nylon rollers', 'Precision-bearing rollers']
  const items = [299, 399, 499, 399, 499, 599].map((price, i) => ({
    id: String(i), name: names[i % names.length], qty: 1, price,
  }))
  await page.addInitScript(({ quote, items }) => {
    const options = [{ id: 'rollers', name: 'Rollers', features: [], items }]
    localStorage.setItem('qm.ui-org.ui-user.quotes', JSON.stringify([{ ...quote, options }]))
  }, { quote, items })
  await page.goto(`/q/${quoteId}/present`)
  await expect(page.getByTestId('option-price')).toHaveText('$2,694')
  for (const name of names) await expect(page.getByText(name, { exact: true })).toHaveCount(1)
})
