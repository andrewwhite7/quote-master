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
  const toast = page.locator('.app-toast').filter({ hasText: /Deposit of .* requested/ })
  await expect(toast).toBeVisible()
  return toast
}

test('invoice toast clears Record payment and is replaced immediately on Remove', async ({ page }) => {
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
    const depositRow = page.locator('.list-row', { hasText: 'Deposit requested' })
    const remove = page.getByRole('button', { name: 'Remove', exact: true })
    await expect(depositRow).toBeVisible()
    const rowBox = (await depositRow.boundingBox())!
    const removeBox = (await remove.boundingBox())!
    expect(overlaps(t, rowBox)).toBe(false)
    expect(overlaps(t, removeBox)).toBe(false)
    await remove.click({ trial: true })
    const desc = depositRow.locator('.dep-sub')
    const clipped = await desc.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(clipped).toBe(false)

    if (width !== 390) return
    // Capture the first frame with the replacement. A retrying count assertion
    // would pass once the old toast finished its 200ms exit animation.
    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    const count = await page.waitForFunction(() => {
      const toasts = [...document.querySelectorAll('.app-toast')]
      return toasts.some(el => el.textContent?.includes('Deposit removed')) && toasts.length
    })
    expect(await count.jsonValue()).toBe(1)
  }

  for (const width of [375, 390, 768, 1280]) await assertClear(width)

  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.goto(invoiceUrl)
  await expect(pay).toBeVisible()
  for (const width of [375, 390, 768, 1280]) await assertClear(width)
})

for (const mode of ['light', 'dark']) {
  test(`Today, tabs and job progress respect the caption floor in ${mode} mode`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('sf-color-mode', theme), mode)
    await directJob(page, `Captions ${rand()}`, 240)

    for (const path of ['job', 'today']) {
      if (path === 'today') await page.goto('/')
      await expect(page.locator('html')).toHaveClass(new RegExp(mode))
      const labels = page.locator(path === 'job' ? '.steps li' : '.tile .t-l')
      await expect(labels).toHaveCount(path === 'job' ? 5 : 2)
      await page.evaluate(() => document.fonts.ready.then(() => true))

      for (const width of [375, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 })
        const tabs = page.locator('nav.tabbar .tab > span:last-child')
        if (path === 'today') {
          await expect(tabs).toHaveCount(5)
          if (width < 1024) await expect(tabs.first()).toBeVisible()
          else await expect(tabs.first()).toBeHidden()
        }
        const captions = path === 'today' ? labels.or(tabs) : labels
        for (const caption of await captions.all()) {
          const size = await caption.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
          expect(size).toBeGreaterThanOrEqual(12)
        }
        const items = path === 'job' ? labels : tabs
        if (path === 'today' && width >= 1024) continue
        for (const item of await items.all()) {
          await expect(item).toBeVisible()
          const fits = await item.evaluate(el => {
            const range = document.createRange()
            range.selectNodeContents(el)
            const box = el.closest('.tab') ?? el
            const bounds = box.getBoundingClientRect()
            const lines = [...range.getClientRects()]
            const maxLines = el.closest('.tab') ? 1 : el.textContent!.trim().split(/\s+/).length
            return lines.length > 0 && lines.length <= maxLines
              && lines.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1
                && line.left >= 0 && line.right <= innerWidth)
          })
          expect(fits, `${await item.innerText()} at ${width}px`).toBe(true)
        }
      }
    }
  })
}
