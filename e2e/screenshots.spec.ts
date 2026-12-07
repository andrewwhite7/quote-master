// Manual design-sweep screenshots. Not part of normal test runs:
//   SCREENSHOT_DIR=design/before npx playwright test e2e/screenshots.spec.ts
// Same data every time, so before/after images line up.
import { mkdirSync } from 'node:fs'
import { test, expect, newQuote, confirmClosedDay } from './fixtures'

const DIR = process.env.SCREENSHOT_DIR
test.skip(!DIR, 'Set SCREENSHOT_DIR to capture design screenshots')

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

test('design screenshots', async ({ page }, info) => {
  mkdirSync(DIR!, { recursive: true })
  const shot = (name: string, fullPage = true) => page.screenshot({ path: `${DIR}/${info.project.name}-${name}.png`, fullPage })

  const quoteId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Jordan Example')
  await page.getByPlaceholder('jane@email.com').fill('jordan@example.com')
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX')
  await page.getByRole('textbox', { name: 'Quote title' }).fill('Spring replacement')
  await expect(page.getByRole('textbox', { name: 'Quote title' })).toHaveValue('Spring replacement')
  await shot('quote-builder')

  // A job and an invoice so the dashboard, job, and invoice pages have content.
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Jordan Example')
  await page.getByPlaceholder('469-555-0100').fill('214-555-0100')
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX')
  await page.getByPlaceholder(/Broken spring/).fill('Broken torsion spring; door stuck halfway.')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('High-Cycle Springs - Pair')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('1149')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await shot('job')

  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  await shot('invoice')

  await page.goto('/')
  await expect(page.getByTestId('todays-jobs')).toContainText('Jordan Example')
  await shot('dashboard')
  await page.goto('/quotes')
  await expect(page.getByRole('heading', { name: 'Quotes', exact: true })).toBeVisible()
  await shot('quotes-list', false)
  void quoteId
  void jobId
})

test('design screenshots: the money screens (phase 3)', async ({ page, browser }, info) => {
  mkdirSync(DIR!, { recursive: true })
  const shot = (p: typeof page, name: string, fullPage = true) => p.screenshot({ path: `${DIR}/${info.project.name}-${name}.png`, fullPage })
  const quoteId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Jordan Example')
  await page.getByPlaceholder('469-555-0100').fill('214-555-0100')
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX')
  await page.locator('.opt-ed .summary').first().click()
  await expect(page.getByPlaceholder('e.g. Protect').or(page.locator('.opt-ed input').first())).toBeVisible()
  await shot(page, 'p3-builder')
  await page.getByRole('button', { name: 'Send' }).click()
  const link = page.getByTestId('customer-link')
  await expect(link).toHaveAttribute('href', /\/s\//, { timeout: 15_000 })
  await shot(page, 'p3-send', false)
  const url = (await link.getAttribute('href'))!
  await page.goto(`/q/${quoteId}/present`)
  await expect(page.locator('.slide, article.opt').first()).toBeVisible()
  await shot(page, 'p3-present')
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const cust = await ctx.newPage()
  await cust.goto(new URL(url).pathname)
  await expect(cust.getByText('Jordan Example')).toBeVisible()
  await shot(cust, 'p3-customer')
  await ctx.close()
})
