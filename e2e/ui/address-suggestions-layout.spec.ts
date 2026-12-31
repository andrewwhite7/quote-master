// Address suggestion list layout after #603 / #604. Places is mocked so this
// never spends the shared Google quota. The office UI opens from a cached
// membership; Supabase is stubbed.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const SUGGESTIONS = [
  { placeId: 'p1', text: '123 Main St, Garland, TX, USA' },
  { placeId: 'p2', text: '123 Main St, Garland, TX 75040, USA' },
  { placeId: 'p3', text: '123 Main Street, Garland, TX, USA' },
  { placeId: 'p4', text: '123 Main St N, Garland, TX, USA' },
  { placeId: 'p5', text: '123 Main Street North, Garland, TX 75040, USA' },
]

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1280, height: 800 },
] as const

async function seedOffice(page: Page, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, mode }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([]))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, mode: scheme })
  await page.route(/supabase\.co|stripe\.com|maps\.googleapis\.com|places\.googleapis\.com/, (route) => route.abort())
  await page.route('**/api/address/suggestions*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ available: true, suggestions: SUGGESTIONS }),
  }))
  await page.route('**/api/address/details*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ available: true, address: SUGGESTIONS[4]!.text }),
  }))
}

async function openNewCustomer(page: Page) {
  await page.goto('/customers')
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'New customer' })).toBeVisible()
}

async function openSuggestions(page: Page) {
  const field = page.getByPlaceholder('123 Main St, Garland')
  await field.fill('123 Main')
  const list = page.getByRole('listbox', { name: 'Address suggestions' })
  await expect(list).toBeVisible()
  await expect(page.getByRole('option')).toHaveCount(5)
  return { field, list }
}

async function lastRowFullyVisible(page: Page) {
  const list = page.getByRole('listbox', { name: 'Address suggestions' })
  const last = page.getByRole('option').nth(4)
  await expect(last).toBeVisible()
  await expect.poll(async () => {
    const box = await list.boundingBox()
    const row = await last.boundingBox()
    if (!box || !row) return false
    return row.y >= box.y - 1 && row.y + row.height <= box.y + box.height + 1
  }).toBe(true)
}

async function headerFits(page: Page) {
  const heading = page.getByRole('heading', { name: 'New customer' })
  await expect(heading).toBeVisible()
  const box = await heading.boundingBox()
  expect(box).toBeTruthy()
  expect(box!.height).toBeLessThan(40)
}

test('five mocked suggestions keep the last row fully visible at 390x844 and 1280x800', async ({ page }) => {
  test.setTimeout(60_000)
  await seedOffice(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await openNewCustomer(page)
  await openSuggestions(page)
  await lastRowFullyVisible(page)

  await page.setViewportSize({ width: 1280, height: 800 })
  await openSuggestions(page)
  await lastRowFullyVisible(page)
})

test('suggestion rows stay fully visible at 390, 820, and 1280 in light and dark', async ({ page }) => {
  test.setTimeout(90_000)
  for (const scheme of ['light', 'dark'] as const) {
    await seedOffice(page, scheme)
    for (const size of VIEWPORTS) {
      await page.setViewportSize(size)
      await openNewCustomer(page)
      await headerFits(page)
      if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
      const { list } = await openSuggestions(page)
      await lastRowFullyVisible(page)
      const option = page.getByRole('option').first()
      await expect(option).toBeVisible()
      const colors = await option.evaluate((el) => {
        const style = getComputedStyle(el)
        return { color: style.color, background: style.backgroundColor }
      })
      expect(colors.color).not.toBe(colors.background)
      if (scheme === 'dark') {
        const listBg = await list.evaluate((el) => getComputedStyle(el).backgroundColor)
        expect(listBg).not.toBe('rgb(255, 255, 255)')
      }
      await page.getByRole('button', { name: 'Cancel' }).first().click()
    }
  }
})

test('a short 390x600 viewport peeks the next suggestion and can scroll to the last row', async ({ page }) => {
  await seedOffice(page)
  await page.setViewportSize({ width: 390, height: 600 })
  await openNewCustomer(page)
  await headerFits(page)
  const { list } = await openSuggestions(page)
  const last = page.getByRole('option').nth(4)
  const listBox = await list.boundingBox()
  const lastBox = await last.boundingBox()
  expect(listBox && lastBox).toBeTruthy()
  const lastFullyVisible = lastBox!.y >= listBox!.y - 1 && lastBox!.y + lastBox!.height <= listBox!.y + listBox!.height + 1
  if (!lastFullyVisible) {
    const peeked = await list.evaluate((el) => {
      const edge = el.getBoundingClientRect().bottom
      return [...el.querySelectorAll('[role="option"]')].some((row) => {
        const box = row.getBoundingClientRect()
        return box.top < edge - 8 && box.bottom > edge + 1
      })
    })
    expect(peeked).toBe(true)
    await last.scrollIntoViewIfNeeded()
  }
  await lastRowFullyVisible(page)
  await last.click()
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue(SUGGESTIONS[4]!.text)
})

test('rotation and a long street name keep the new customer header and address field usable', async ({ page }) => {
  await seedOffice(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await openNewCustomer(page)
  await headerFits(page)
  await openSuggestions(page)
  await lastRowFullyVisible(page)

  await page.setViewportSize({ width: 844, height: 390 })
  await headerFits(page)
  await expect(page.getByRole('listbox', { name: 'Address suggestions' })).toBeVisible()
  const last = page.getByRole('option').nth(4)
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await headerFits(page)
  await lastRowFullyVisible(page)

  const field = page.getByPlaceholder('123 Main St, Garland')
  const longStreet = '123 Extraordinarily Long Street Name That Should Stay Inside The Address Field, Garland, TX'
  await field.fill(longStreet)
  await expect(field).toHaveValue(longStreet)
  const fieldBox = await field.boundingBox()
  expect(fieldBox).toBeTruthy()
  expect(fieldBox!.width).toBeLessThanOrEqual(390)
  const overflow = await field.evaluate((el) => el.scrollWidth >= el.clientWidth)
  expect(overflow).toBe(true)
})
