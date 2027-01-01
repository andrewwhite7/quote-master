// Address list and photo grid layout (#593). Places is mocked. No Google call.
import { readFileSync } from 'node:fs'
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
  { placeId: 'p5', text: '123 Extraordinarily Long Street Name That Should Stay Inside The Address Field, Garland, TX 75040, USA' },
]

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1280, height: 800 },
] as const

const photos = [1, 2, 3, 4].map(n => ({
  id: `ph-${n}`,
  jobId: 'j-photo',
  path: `ui-org/ph-${n}.jpg`,
  contentType: 'image/jpeg',
  size: 1200,
  takenAt: '2026-12-28T12:00:00.000Z',
  createdAt: '2026-12-28T12:00:00.000Z',
}))

async function seedOffice(page: Page, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, mode, photoRows }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-photo', createdAt: '2026-12-28T12:00:00.000Z', updatedAt: '2026-12-28T12:00:00.000Z',
      status: 'in_progress', customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '123 Main St' },
      customerId: 'c-photo', serviceAddress: '123 Extraordinarily Long Street Name That Should Stay Inside The Address Field, Garland, TX',
      description: 'Photo layout', items: [], scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.photos`, JSON.stringify(photoRows))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, mode: scheme, photoRows: photos })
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

async function noPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  expect(overflow).toBeLessThanOrEqual(1)
}

test('address suggestions and a long address stay usable at 390, 820, and 1280 in light and dark', async ({ page }) => {
  test.setTimeout(90_000)
  for (const scheme of ['light', 'dark'] as const) {
    await seedOffice(page, scheme)
    for (const size of VIEWPORTS) {
      await page.setViewportSize(size)
      await page.goto('/customers')
      await page.getByRole('button', { name: 'Customer', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'New customer' })).toBeVisible()
      const field = page.getByPlaceholder('123 Main St, Garland')
      await field.fill('123 Main')
      const list = page.getByRole('listbox', { name: 'Address suggestions' })
      await expect(list).toBeVisible()
      const last = page.getByRole('option').nth(4)
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeVisible()
      const covered = await last.evaluate((el) => {
        const row = el.getBoundingClientRect()
        const bars = [...document.querySelectorAll('.tabbar, .confirm-footer, [data-testid="job-field-actions"]')]
        return bars.some((bar) => {
          const box = bar.getBoundingClientRect()
          return row.bottom > box.top + 1 && row.top < box.bottom - 1 && row.right > box.left && row.left < box.right
        })
      })
      expect(covered, `${scheme} ${size.width} suggestion covered`).toBe(false)
      await last.click()
      await expect(field).toHaveValue(SUGGESTIONS[4]!.text)
      const fieldBox = await field.boundingBox()
      expect(fieldBox).toBeTruthy()
      expect(fieldBox!.width).toBeLessThanOrEqual(size.width)
      await noPageOverflow(page)
      await page.getByRole('button', { name: 'Cancel' }).first().click()
    }
  }
})

test('photo grid and a HEIC pick stay on the job at 390, 820, and 1280 in light and dark', async ({ page }) => {
  test.setTimeout(90_000)
  const heic = readFileSync('tests/fixtures/photos/sample.heic')
  for (const scheme of ['light', 'dark'] as const) {
    await seedOffice(page, scheme)
    for (const size of VIEWPORTS) {
      await page.setViewportSize(size)
      await page.goto('/jobs/j-photo')
      await expect(page.getByRole('heading', { name: 'Jordan Example' })).toBeVisible()
      const grid = page.locator('.photo-grid')
      await expect(grid).toBeVisible()
      await expect(page.locator('.photo-card')).toHaveCount(4)
      await noPageOverflow(page)
      const cards = page.locator('.photo-card')
      const first = await cards.nth(0).boundingBox()
      const second = await cards.nth(1).boundingBox()
      expect(first && second).toBeTruthy()
      expect(first!.width).toBeGreaterThan(80)
      if (size.width <= 420) expect(second!.y).toBeGreaterThanOrEqual(first!.y)
    }
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/jobs/j-photo')
  await page.locator('.photo-file-input').setInputFiles({
    name: 'IMG_1042.HEIC',
    mimeType: 'image/heic',
    buffer: heic,
  })
  await expect(page.getByText('That file is an unsupported photo.')).toHaveCount(0)
  await expect(page.locator('.photo-card')).toHaveCount(5)
})
