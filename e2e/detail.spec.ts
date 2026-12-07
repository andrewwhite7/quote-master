// Phase 4 detail screens (docs/DESIGN-SYSTEM.md §8): the job and invoice
// screens restyled to the phase 1–2 standard — status as an icon + word
// badge from the one table, Nuxt UI actions, Lucide instead of emoji, and
// the device dark mode (these screens are not forced light).
import type { Page } from '@playwright/test'
import { test, expect, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate())}`
const bg = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => getComputedStyle(e).backgroundColor)

/** Service call with no quote: one custom line, scheduled today. Returns the job id. */
async function directJob(page: Page, name: string, price: number) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Diagnostic visit')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill(String(price))
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

test('job detail: status is a badge with an icon and a word, and the one big button drives the flow', async ({ page }) => {
  const jobId = await directJob(page, `Badge ${rand()}`, 120)
  await page.goto(`/jobs/${jobId}`)
  const badge = page.getByTestId('job-status')
  await expect(badge).toHaveText('Scheduled')
  await expect(badge.locator('.iconify')).toBeVisible() // never color alone

  await page.getByRole('button', { name: /Start job/ }).click()
  await expect(badge).toHaveText('In progress')
  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invBadge = page.getByTestId('invoice-status')
  await expect(invBadge).toHaveText('Unpaid')
  await expect(invBadge.locator('.iconify')).toBeVisible()
})

test('job and invoice details follow the device dark mode (not forced light)', async ({ page }) => {
  const jobId = await directJob(page, `Dark ${rand()}`, 60)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceUrl = page.url()

  await page.goto('/settings')
  const light = await bg(page, 'body')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)

  await page.goto(`/jobs/${jobId}`)
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect.poll(() => bg(page, 'body')).not.toBe(light)
  await page.goto(invoiceUrl)
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect(page.getByTestId('invoice-status')).toBeVisible()
})

test('invoice sheets: payment methods are tappable radios with icons; the deposit sheet keeps its pills', async ({ page }) => {
  await directJob(page, `Sheets ${rand()}`, 300)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)

  await page.getByRole('button', { name: /Record payment/ }).click()
  for (const m of ['Card', 'Cash', 'Check', 'Zelle', 'Venmo']) {
    const radio = page.getByRole('radio', { name: m })
    await expect(radio).toBeVisible()
    await expect(radio.locator('.iconify')).toBeVisible()
  }
  await page.getByRole('radio', { name: 'Cash' }).click()
  await expect(page.getByRole('radio', { name: 'Cash' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('button', { name: 'Request deposit' }).click()
  await expect(page.getByRole('group', { name: 'Deposit type' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
})

test('job detail: change status is a tap list, and a dateless job reads Not scheduled', async ({ page }) => {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Dateless ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('No date yet')
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByTestId('job-status')).toHaveText('Not scheduled')
  await page.getByRole('button', { name: 'Change status' }).click()
  await page.locator('.sheet').getByRole('button', { name: 'In progress' }).click()
  await expect(page.getByTestId('job-status')).toHaveText('In progress')
})

const overlaps = (a: { x: number, y: number, width: number, height: number }, b: { x: number, y: number, width: number, height: number }) =>
  a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1 && a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1

/** Deposit save keeps the money bar up and shows a toast on this page. */
async function depositToast(page: Page) {
  await page.getByRole('button', { name: /^(Request|Change) deposit$/ }).click()
  await page.getByRole('spinbutton', { name: 'Deposit value' }).fill('40')
  await page.getByRole('button', { name: 'Save deposit' }).click()
  // A new toast replaces the last, but the old one stays in the DOM until its
  // exit animation ends. The open one is the one just shown. Wait until the
  // leaving one is gone so the gap is that toast at rest, not two stacked.
  const toasts = page.locator('.app-toast')
  const toast = page.locator('.app-toast[data-state="open"]').last()
  await expect(toast).toBeVisible()
  await expect(toasts).toHaveCount(1)
  return toast
}

test('invoice toast sits above Record payment at 375, 768 and 1280', async ({ page }) => {
  test.setTimeout(60_000)
  await directJob(page, `Toast ${rand()}`, 240)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceUrl = page.url()
  const bar = page.getByRole('region', { name: 'Payment' })
  const pay = page.getByRole('button', { name: 'Record payment' })
  await expect(pay).toBeVisible()

  async function assertClear(width: number) {
    await page.setViewportSize({ width, height: 900 })
    // The bar publishes its real height; the toaster reads --actionbar-h.
    await expect.poll(async () => {
      const published = (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--actionbar-h'))).trim()
      const h = await bar.evaluate((el) => `${el.offsetHeight}px`)
      return published === h && h !== '0px'
    }).toBe(true)
    const toast = await depositToast(page)
    // It slides up; where it rests is what counts. 8px matches the tab-bar toast check.
    await expect.poll(async () => {
      const t = await toast.boundingBox()
      const b = await bar.boundingBox()
      if (!t || !b) return -1
      return b.y - (t.y + t.height)
    }, { timeout: 2000 }).toBeGreaterThanOrEqual(8)
    const t = (await toast.boundingBox())!
    const p = (await pay.boundingBox())!
    expect(overlaps(t, p)).toBe(false)
    expect(t.x).toBeGreaterThanOrEqual(0)
    expect(t.x + t.width).toBeLessThanOrEqual(width + 1)
    await pay.click({ trial: true })
  }

  for (const width of [375, 768, 1280]) await assertClear(width)

  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.goto(invoiceUrl)
  await expect(pay).toBeVisible()
  for (const width of [375, 768, 1280]) await assertClear(width)
})

test('job and invoice detail keep the desktop sidebar at 1280, and stay a plain stack on phones', async ({ page }) => {
  const jobId = await directJob(page, `Shell ${rand()}`, 90)
  const side = page.getByRole('complementary', { name: 'Main menu' })
  const tabs = page.getByRole('navigation', { name: 'Tabs' })

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-status')).toBeVisible()
  await expect(side).toBeVisible()
  await expect(tabs).toBeHidden()
  const s = (await side.boundingBox())!, h = (await page.locator('h1').first().boundingBox())!
  expect(h.x).toBeGreaterThanOrEqual(s.x + s.width)

  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  await expect(page.getByTestId('invoice-status')).toBeVisible()
  await expect(side).toBeVisible()
  await expect(side.getByRole('link', { name: 'Jobs' })).toBeVisible()

  // Phone and iPad portrait: no sidebar, and no tab bar on a detail screen.
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(side).toBeHidden()
    await expect(tabs).toBeHidden()
  }
})
