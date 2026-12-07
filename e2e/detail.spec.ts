// Kept from dev (#101): the invoice toast must clear the Record payment button.
import type { Page } from '@playwright/test'
import { test, expect, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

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
