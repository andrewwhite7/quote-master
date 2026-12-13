// Phone checks that need a real iPhone-sized browser. The Chromium job does not run these.
import type { Page } from '@playwright/test'
import { test, expect, admin, newQuote } from './fixtures'
import { expectCreateDateInputKeepsFormNodes } from './jobDateDom'

const rand = () => Math.random().toString(36).slice(2, 8)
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
    await item.scrollIntoViewIfNeeded()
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

test('touch date picker: a finger tap opens the phone’s picker and the chosen day saves', { tag: '@iphone' }, async ({ page, team }) => {
  await page.addInitScript(() => {
    HTMLInputElement.prototype.showPicker = function () { (window as unknown as { __picker: boolean }).__picker = true }
  })
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Touch Date ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('Touch date check')
  await page.getByRole('button', { name: 'Open calendar' }).tap()
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBe(true)
  await page.locator('.native-picker').evaluate((el: HTMLInputElement) => {
    el.value = '2026-12-15'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.locator('#job-date')).toHaveValue('2026-12-15')

  await page.getByRole('button', { name: 'Open calendar' }).focus()
  await page.keyboard.press('Enter')
  const cal = page.getByTestId('calendar')
  await expect(cal).toBeVisible()
  const day = (await cal.locator('.cal-day:not(.out):not(.sun):not(.sel)').first().getAttribute('data-date'))!
  await cal.locator(`.cal-day[data-date="${day}"]`).tap()
  await expect(page.locator('#job-date')).toHaveValue(day)

  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.scheduledDate).toBe(day)
})

test('create job: the date input does not add or remove a node in the form', { tag: '@iphone' }, async ({ page }) => {
  await expectCreateDateInputKeepsFormNodes(page)
})

test('offline: the app reloads from the offline cache and Check for updates says it needs signal', { tag: '@iphone' }, async ({ page, context }) => {
  await underOfflineCache(page, '/settings')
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
