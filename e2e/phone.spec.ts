// Phone form factor checks (GitHub issue #3): the gate for promoting the
// redesign to production. Muse's cloud browser is desktop-only and can't do
// touch or offline, so these run here, on the iPhone profile.
import type { Page } from '@playwright/test'
import { test, expect, dbQuote, newQuote, swipeLeft, skipServiceWorker } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
test.beforeEach(({ page: _ }, info) => test.skip(info.project.name !== 'iPhone', 'phone checks'))

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!

/**
 * WCAG contrast of an element's text against what's behind it: its own fill,
 * or the nearest ancestor's when it's see-through. Colors go through a canvas,
 * so any CSS format (rgb, lab, oklch: Tailwind 4 uses those) is read right.
 */
async function contrast(page: Page, textSel: string) {
  return page.locator(textSel).first().evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const rgba = (c: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data] }
    const lum = ([r, g, b]: number[]) => [r!, g!, b!].map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0)
    let bgEl: Element | null = el
    while (bgEl && rgba(getComputedStyle(bgEl).backgroundColor)[3]! < 128) bgEl = bgEl.parentElement
    const fg = lum(rgba(getComputedStyle(el).color))
    const bg = lum(rgba(getComputedStyle(bgEl ?? document.body).backgroundColor))
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
  })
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
    expect(await contrast(page, 'nav.tabbar a[aria-current="page"]')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(page, 'nav.tabbar a:not([aria-current])')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(page, 'h1')).toBeGreaterThanOrEqual(4.5)
    await page.screenshot({ path: 'test-results/phone-dark-today.png' })

    await newQuote(page)
    await expect(page.locator('.actionbar')).toBeVisible()
    const bar = page.locator('.actionbar a, .actionbar button')
    const n = await bar.count()
    expect(n).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < n; i++) {
      await expect(bar.nth(i)).toBeVisible()
      const name = (await bar.nth(i).innerText()).trim()
      expect(await contrast(page, `.actionbar :is(a, button) >> nth=${i}`), name).toBeGreaterThanOrEqual(4.5)
    }
    expect(await contrast(page, '.ab-range')).toBeGreaterThanOrEqual(4.5)
    expect(await contrast(page, '.status-card .st-label')).toBeGreaterThanOrEqual(4.5)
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
  await skipServiceWorker(page)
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

const overlaps = (a: { x: number, y: number, width: number, height: number }, b: { x: number, y: number, width: number, height: number }) =>
  a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1 && a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1

/** Nothing drawn outside the viewport, and the update pill doesn't cover the title. */
async function phoneLayout(page: Page, widths: number[]) {
  const banner = page.getByRole('button', { name: /New version ready/ })
  const title = page.locator('h1').first()
  for (const width of widths) {
    await page.setViewportSize({ width, height: 852 })
    await expect(banner).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 0))
    const vw = page.viewportSize()!.width
    const bb = (await banner.boundingBox())!
    const tb = (await title.boundingBox())!
    expect(overlaps(bb, tb), `update pill covers the title at ${width}`).toBe(false)
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `title clipped at ${width}`).toBe(true)
    expect(bb.x, `pill off the left at ${width}`).toBeGreaterThanOrEqual(0)
    expect(bb.x + bb.width, `pill off the right at ${width}`).toBeLessThanOrEqual(vw)
    const off = await page.evaluate(() => {
      const W = innerWidth
      const inScroller = (el: Element) => {
        for (let p = el.parentElement; p; p = p.parentElement) {
          const s = getComputedStyle(p)
          if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1) return true
        }
        return false
      }
      return [...document.querySelectorAll('body *')]
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.right > W + 1 && r.left < W && !inScroller(el) })
        .slice(0, 5)
        .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`)
    })
    expect(off, `overflow at ${width}`).toEqual([])
  }
}

async function headerTargets(page: Page, widths: number[], kind: 'quote' | 'job') {
  const header = page.locator('.topbar')
  await page.evaluate(() => document.documentElement.style.setProperty('--safe-top', '24px'))
  await expect(page.getByRole('button', { name: /New version ready/ })).toBeVisible({ timeout: 12_000 })
  await expect.poll(async () => (await page.getByRole('button', { name: /New version ready/ }).boundingBox())?.y).toBeGreaterThanOrEqual(24)
  const actions = kind === 'quote'
    ? [header.getByRole('button', { name: /^(Save|Saving…|Saved)$/ }), header.getByRole('button', { name: 'More', exact: true })]
    : [header.getByRole('link', { name: 'Edit', exact: true }), header.getByRole('button', { name: 'More', exact: true })]
  if (kind === 'job') {
    for (const action of actions) await expect(action.locator('.iconify')).toBeVisible()
  }
  for (const width of widths) {
    await page.setViewportSize({ width, height: 852 })
    await page.evaluate(() => window.scrollTo(0, 0))
    const banner = (await page.getByRole('button', { name: /New version ready/ }).boundingBox())!
    const title = (await header.locator('h1').boundingBox())!
    const back = (await header.locator('.side').first().boundingBox())!
    const boxes = []
    for (const [i, action] of actions.entries()) {
      await expect(action).toBeVisible()
      const b = (await action.boundingBox())!
      expect(b.width).toBeGreaterThanOrEqual(44)
      expect(b.height).toBeGreaterThanOrEqual(kind === 'quote' && i === 0 ? 48 : 44)
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(width)
      expect(b.y).toBeGreaterThanOrEqual(24)
      expect(overlaps(b, banner)).toBe(false)
      expect(overlaps(b, title)).toBe(false)
      expect(overlaps(b, back)).toBe(false)
      boxes.push(b)
    }
    expect(overlaps(boxes[0]!, boxes[1]!)).toBe(false)
  }
}

test('7. update pill, Present and option controls don’t overlap at 375, 393, 768 and 1280', async ({ page }) => {
  test.setTimeout(90_000)
  await skipServiceWorker(page)
  await page.route('**/api/version*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"newer-overlap"}' }))
  const quoteId = await newQuote(page)
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Overlap Job')
  await page.getByPlaceholder(/Broken spring/).fill('Spring replacement')
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)/)
  const jobUrl = page.url()
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceUrl = page.url()

  const widths = [375, 393, 768, 1280]
  await page.goto(`/q/${quoteId}`)
  await expect(page.getByRole('button', { name: /New version ready/ })).toBeVisible({ timeout: 12_000 })
  await phoneLayout(page, widths)
  await headerTargets(page, widths, 'quote')
  // Back to the phone width the bug was reported at, and check the builder controls.
  await page.setViewportSize({ width: 393, height: 852 })
  await page.evaluate(() => window.scrollTo(0, 0))
  const banner = (await page.getByRole('button', { name: /New version ready/ }).boundingBox())!
  const save = (await page.getByRole('button', { name: /^(Save|Saving…|Saved)$/ }).boundingBox())!
  expect(overlaps(banner, save)).toBe(false)
  const present = page.getByRole('link', { name: 'Present' })
  const pb = (await present.boundingBox())!
  expect(393 - (pb.x + pb.width)).toBeGreaterThanOrEqual(12)
  await page.locator('.opt-ed').first().scrollIntoViewIfNeeded()
  for (const chev of await page.locator('.opt-ed .chev').all()) {
    const cb = await chev.boundingBox()
    if (!cb) continue
    expect(overlaps(banner, cb)).toBe(false)
    expect(overlaps(pb, cb)).toBe(false)
    expect(cb.x + cb.width).toBeLessThanOrEqual(393)
  }
  await page.screenshot({ path: 'test-results/phone-overlap-quote.png' })

  await page.goto(jobUrl)
  await expect(page.getByRole('button', { name: /New version ready/ })).toBeVisible({ timeout: 12_000 })
  await phoneLayout(page, widths)
  await headerTargets(page, widths, 'job')
  await page.screenshot({ path: 'test-results/phone-overlap-job.png' })

  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.goto(`/q/${quoteId}`)
  await headerTargets(page, widths, 'quote')
  await page.goto(jobUrl)
  await headerTargets(page, widths, 'job')

  await page.goto(invoiceUrl)
  await expect(page.getByRole('button', { name: /New version ready/ })).toBeVisible({ timeout: 12_000 })
  await phoneLayout(page, widths)
  await page.screenshot({ path: 'test-results/phone-overlap-invoice.png' })
})
