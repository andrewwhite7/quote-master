// Phone form factor checks (GitHub issue #3): the gate for promoting the
// redesign to production. Muse's cloud browser is desktop-only and can't do
// touch or offline, so these run here, on the iPhone profile.
import type { Page } from '@playwright/test'
import { test, expect, dbQuote, newQuote, swipeLeft } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
test.beforeEach(({ page: _ }, info) => test.skip(info.project.name !== 'iPhone', 'phone checks'))

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!

/** WCAG contrast between an element's text and the background of `bgSel`. */
async function contrast(page: Page, textSel: string, bgSel: string) {
  return page.evaluate(([t, b]) => {
    const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number)
    const lum = (c: string) => {
      const [r, g, bl] = rgb(c).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
    }
    const fg = lum(getComputedStyle(document.querySelector(t!)!).color)
    const bg = lum(getComputedStyle(document.querySelector(b!)!).backgroundColor)
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
  }, [textSel, bgSel])
}

async function underOfflineCache(page: Page, path: string) {
  await page.goto(path)
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
}

test('1. phone width: every tab and every More item is reachable; the last line of a quote clears the Send / Present bar', async ({ page }) => {
  const vw = page.viewportSize()!.width
  await page.goto('/')
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  for (const link of await tabs.getByRole('link').all()) {
    const b = (await link.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(0)
    expect(b.x + b.width).toBeLessThanOrEqual(vw)
    expect(b.height).toBeGreaterThanOrEqual(44) // a finger-sized target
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
    await item.click({ trial: true }) // nothing covers it
  }

  // A long quote: the last thing on the page, scrolled to the bottom, sits above the bar.
  await newQuote(page)
  await page.locator('.opt-ed .summary').first().click()
  await expect(page.locator('.actionbar')).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(200)
  const last = await page.evaluate(() => {
    const kids = [...document.querySelectorAll('.page > *')].filter((e) => e.getBoundingClientRect().height > 0)
    return kids.at(-1)!.getBoundingClientRect().bottom
  })
  expect(last).toBeLessThanOrEqual((await box(page, '.actionbar')).y)
})

test('2. touch date picker: a finger tap opens the phone’s picker and the chosen day saves; a tapped day in the in-page calendar selects', async ({ page, team }) => {
  await page.addInitScript(() => {
    HTMLInputElement.prototype.showPicker = function () { (window as unknown as { __picker: boolean }).__picker = true }
  })
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Touch Date ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('Touch date check')
  // Finger: the native wheel picker (iOS). Choosing a day there fires input/change.
  await page.getByRole('button', { name: 'Open calendar' }).tap()
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBe(true)
  await page.locator('.native-picker').evaluate((el: HTMLInputElement) => {
    el.value = '2026-12-15'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.locator('#job-date')).toHaveValue('2026-12-15')

  // In-page calendar (opened from a keyboard, e.g. an iPad case), with a finger tap on a day.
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
  const { admin } = await import('./fixtures')
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.scheduledDate).toBe(day)
})

test('3. dark mode at phone width: Today and a quote, bottom bars readable', async ({ page }) => {
  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  try {
    await page.goto('/')
    await expect(page.locator('nav.tabbar')).toBeVisible()
    // Current tab and the others, against the bar.
    expect(await contrast(page, 'nav.tabbar a[aria-current="page"]', 'nav.tabbar')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(page, 'nav.tabbar a:not([aria-current])', 'nav.tabbar')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(page, 'h1', 'body')).toBeGreaterThanOrEqual(4.5)
    await page.screenshot({ path: 'test-results/phone-dark-today.png' })

    await newQuote(page)
    await expect(page.locator('.actionbar')).toBeVisible()
    for (const b of await page.locator('.actionbar a, .actionbar button').all()) {
      await expect(b).toBeVisible()
      const ok = await b.evaluate((el) => {
        const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 4).map(Number)
        const lum = (c: string) => {
          const [r, g, bl] = rgb(c).slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
        }
        // The button's own fill, or the bar's when the button is see-through.
        let bgEl: Element | null = el
        while (bgEl) { const c = rgb(getComputedStyle(bgEl).backgroundColor); if (c.length === 3 || c[3]! > 0.5) break; bgEl = bgEl.parentElement }
        const fg = lum(getComputedStyle(el).color), bg = lum(getComputedStyle(bgEl ?? document.body).backgroundColor)
        return { text: el.textContent?.trim(), ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) }
      })
      expect(ok.ratio, ok.text).toBeGreaterThanOrEqual(4.5)
    }
    expect(await contrast(page, '.status-card', '.status-card')).toBeGreaterThanOrEqual(4.5)
    await page.screenshot({ path: 'test-results/phone-dark-quote.png' })
  } finally {
    await page.goto('/settings')
    await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Light' }).click()
  }
})

test('4. offline: the app reloads from the offline cache and Check for updates says “Offline. Try again with signal.”', async ({ page, context }) => {
  await underOfflineCache(page, '/settings')
  await context.setOffline(true)
  try {
    await page.reload()
    await expect(page.getByRole('button', { name: 'Check for updates' })).toBeVisible()
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    await page.getByRole('button', { name: 'Check for updates' }).click()
    await expect(page.getByText('Offline. Try again with signal.')).toBeVisible()
    await expect(page.getByText(/You have the latest version/)).toHaveCount(0)
  } finally {
    await context.setOffline(false)
  }
})

test('5. delete toast sits above the tab bar, and Undo still works 8 seconds later', async ({ page, team }) => {
  const name = `Toast Spot ${rand()}`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe(name)
  await page.goto('/quotes')
  const row = page.locator('.qline', { hasText: name })
  await swipeLeft(page, row.locator('.swipe'), 0.25)
  await row.locator('.action').click()
  await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
  await expect(row).toHaveCount(0)
  const toast = page.locator('.app-toast')
  await expect(toast).toBeVisible()
  const bar = await box(page, 'nav.tabbar')
  // It slides up from the bottom edge; where it comes to rest is what counts.
  await expect.poll(async () => { const b = (await toast.boundingBox())!; return b.y + b.height }).toBeLessThanOrEqual(bar.y - 8)
  const t = (await toast.boundingBox())!
  expect(t.x).toBeGreaterThanOrEqual(0)
  expect(t.x + t.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.waitForTimeout(8000)
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect(row).toHaveCount(1)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(false)
})

test('6. “New version ready” shows at phone width when a newer build deploys mid-session', async ({ page }) => {
  await page.clock.install()
  await page.goto('/')
  await page.clock.fastForward('00:05') // the launch check: still the current build
  const banner = page.getByRole('button', { name: /New version ready/ })
  await expect(banner).toHaveCount(0)
  // A newer build is deployed while the app is open.
  await page.route('**/api/version*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"newer789"}' }))
  await page.clock.fastForward('00:40')
  // The phone comes back to the app (iOS: switching back from another app).
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(banner).toBeVisible()
  const b = (await banner.boundingBox())!
  expect(b.x).toBeGreaterThanOrEqual(0)
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  expect(b.y).toBeGreaterThanOrEqual(0)
  await page.screenshot({ path: 'test-results/phone-update-banner.png' })
  await Promise.all([page.waitForEvent('load'), banner.click()])
})
