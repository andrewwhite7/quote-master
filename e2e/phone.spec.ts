// Phone checks that need a real iPhone-sized browser. The Chromium job does not run these.
import type { Page } from '@playwright/test'
import { test, expect, newQuote } from './fixtures'
import { expectCreateDateInputKeepsFormNodes } from './jobDateDom'

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!

async function underOfflineCache(page: Page, path: string) {
  await page.goto(path)
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
}

test('phone width: every tab and every More item is reachable; the last line of a quote clears the Send / Present bar', { tag: '@iphone' }, async ({ page }) => {
  const vw = page.viewportSize()!.width
  await page.goto('/')
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  for (const link of await tabs.getByRole('link').all()) {
    const b = (await link.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width).toBeLessThanOrEqual(vw)
    expect(b.height).toBeGreaterThanOrEqual(44)
  }
  await tabs.getByRole('link', { name: 'More' }).click()
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible()
  const items = page.locator('.page .list-row')
  expect(await items.count()).toBeGreaterThan(0)
  const bar = await box(page, 'nav.tabbar')
  for (const item of await items.all()) {
    // scrollIntoViewIfNeeded stops once the row is in the layout viewport.
    // On iPhone WebKit the last More rows sit in that viewport but under the
    // tab bar, so center the row and still require it to clear the bar.
    await item.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
    const b = (await item.boundingBox())!
    expect(b.y + b.height, await item.innerText()).toBeLessThanOrEqual(bar.y)
    await item.click({ trial: true })
  }

  await newQuote(page)
  await page.locator('.opt-ed .summary').first().click()
  await expect(page.locator('.actionbar')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(async () => {
    const last = await page.evaluate(() => {
      const kids = [...document.querySelectorAll('.page > *')].filter((e) => e.getBoundingClientRect().height > 0)
      return kids.at(-1)!.getBoundingClientRect().bottom
    })
    return last <= (await box(page, '.actionbar')).y
  }).toBe(true)
})

test('create job: the date input does not add or remove a node in the form', { tag: '@iphone' }, async ({ page }) => {
  await expectCreateDateInputKeepsFormNodes(page)
})

test('offline: the app reloads from the offline cache and Check for updates says it needs signal', { tag: '@iphone' }, async ({ page, context }) => {
  await underOfflineCache(page, '/settings')
  // A controller can attach before the settings route has finished loading.
  await expect(page.getByRole('button', { name: 'Check for updates' })).toBeVisible()
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })
  await context.setOffline(true)
  try {
    await page.reload()
    await expect(page.getByRole('button', { name: 'Check for updates' })).toBeVisible()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await page.getByRole('button', { name: 'Check for updates' }).click()
    await expect(page.getByText('Offline. Try again with signal.', { exact: true })).toBeVisible()
    await expect(page.getByText(/You have the latest version/)).toHaveCount(0)
  } finally {
    await context.setOffline(false)
  }
})
