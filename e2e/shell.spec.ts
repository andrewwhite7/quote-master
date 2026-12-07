// Phase 1 shell (docs/DESIGN-SYSTEM.md §5): tabs or sidebar, nothing hidden
// behind the bottom bars, dark mode per device, and the company brand color.
import type { Page } from '@playwright/test'
import { test, expect, admin, newQuote } from './fixtures'

/** Scrolled to the bottom: how far the page's last content sits below the top of a fixed bar (≤ 0 = clear). */
async function hiddenBehind(page: Page, bar: string) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.waitForTimeout(150)
  return page.evaluate((sel) => {
    const kids = [...document.querySelectorAll('.page > *')].filter((e) => e.getBoundingClientRect().height > 0)
    const last = kids.at(-1)!.getBoundingClientRect().bottom
    return last - document.querySelector(sel)!.getBoundingClientRect().top
  }, bar)
}
const bg = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => getComputedStyle(e).backgroundColor)

test('tabs: Today · Quotes · Jobs · Customers · More, and More holds the rest', async ({ page }) => {
  await page.goto('/')
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  await expect(tabs.getByRole('link')).toHaveText(['Today', 'Quotes', 'Jobs', 'Customers', 'More'])
  await expect(tabs.getByRole('link', { name: 'Today' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('complementary', { name: 'Main menu' })).toBeHidden()

  await tabs.getByRole('link', { name: 'Quotes' }).click()
  await expect(page).toHaveURL('/quotes')
  await expect(page.getByRole('heading', { name: 'Quotes', exact: true })).toBeVisible()

  await tabs.getByRole('link', { name: 'More' }).click()
  await expect(page.getByRole('heading', { name: 'More' })).toBeVisible()
  for (const name of ['Pricebook', 'Team', 'Settings', 'Recently deleted']) await expect(page.locator('.page').getByRole('link', { name: new RegExp(name) })).toBeVisible()
  await page.locator('.page').getByRole('link', { name: /Settings/ }).click()
  await expect(tabs.getByRole('link', { name: 'More' })).toHaveAttribute('aria-current', 'page')

  // Today's "Waiting on customer" opens Quotes filtered to Sent.
  await page.goto('/')
  await page.getByRole('link', { name: /Waiting on customer/ }).click()
  await expect(page).toHaveURL('/quotes?status=sent')
  await expect(page.locator('.pills button.on .f-label')).toHaveText('sent')
  // Picking All updates the address too.
  await page.locator('.pills').getByRole('button', { name: 'all' }).click()
  await expect(page).toHaveURL('/quotes')
})

test('iPad landscape and desktop get a sidebar instead of tabs', async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 })
  await page.goto('/jobs')
  const side = page.getByRole('complementary', { name: 'Main menu' })
  await expect(side).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeHidden()
  await expect(side.getByRole('link', { name: 'Jobs' })).toHaveAttribute('aria-current', 'page')
  for (const name of ['Today', 'Quotes', 'Customers', 'Pricebook', 'Team', 'Settings']) await expect(side.getByRole('link', { name })).toBeVisible()
  // Content starts to the right of the sidebar.
  const s = (await side.boundingBox())!, h = (await page.locator('h1').first().boundingBox())!
  expect(h.x).toBeGreaterThanOrEqual(s.x + s.width)
})

test('job and quote filters have finger-sized targets in light and dark', async ({ page }) => {
  for (const appearance of ['Light', 'Dark']) {
    await page.goto('/settings')
    await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: appearance }).click()
    for (const path of ['/jobs', '/quotes']) {
      await page.goto(path)
      const filters = page.getByRole('group', { name: 'Show' }).getByRole('button')
      await expect(filters).toHaveCount(path === '/jobs' ? 2 : 5)
      for (const width of [375, 768, 1280]) {
        await page.setViewportSize({ width, height: 852 })
        for (const filter of await filters.all()) {
          const b = (await filter.boundingBox())!
          expect(b.width).toBeGreaterThanOrEqual(44)
          expect(b.height).toBeGreaterThanOrEqual(44)
        }
      }
    }
  }
})

test('nothing ends up hidden behind the tab bar or the quote editor’s Send / Present bar', async ({ page }) => {
  for (const path of ['/', '/quotes', '/more', '/settings']) {
    await page.goto(path)
    await expect(page.locator('h1').first()).toBeVisible()
    expect(await hiddenBehind(page, 'nav.tabbar'), path).toBeLessThanOrEqual(0)
  }
  await newQuote(page)
  await expect(page.locator('.actionbar')).toBeVisible()
  expect(await hiddenBehind(page, '.actionbar')).toBeLessThanOrEqual(0)
  // Solid, so nothing shows through while scrolling (any transparency did).
  for (const bar of ['.actionbar']) expect(await bg(page, bar)).toMatch(/^rgb\(/)
  await page.goto('/')
  expect(await bg(page, 'nav.tabbar')).toMatch(/^rgb\(/)
})

test('dark mode is per device; customer pages and Present stay light', async ({ page }) => {
  const id = await newQuote(page)
  await page.goto('/settings')
  const light = await bg(page, 'body')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await expect.poll(() => bg(page, 'body')).not.toBe(light)
  await page.reload()
  await expect(page.locator('html')).toHaveClass(/dark/)

  await page.goto(`/q/${id}/present`)
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Light' }).click()
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await expect.poll(() => bg(page, 'body')).toBe(light)
})

test('Settings › Brand recolors the app for the whole company', async ({ page, team }) => {
  const navy = 'rgb(27, 58, 92)'
  const brand = async () => (await admin.from('organizations').select('settings').eq('id', team.orgId).single()).data?.settings?.brand
  const newQuoteButton = 'a.act[href="/quotes?new=1"]' // Today's "New quote"
  await page.goto('/')
  await expect.poll(() => bg(page, newQuoteButton)).toBe(navy)
  try {
    await page.goto('/settings')
    await page.getByRole('group', { name: 'Brand color' }).locator('[data-brand="orange"]').click()
    await expect(page.locator('[data-brand="orange"]')).toHaveAttribute('aria-pressed', 'true')
    // Saved on the company, so every device gets it.
    await expect.poll(brand, { timeout: 15_000 }).toBe('orange')
    await page.goto('/')
    const orange = 'oklch(0.553 0.195 38.402)' // Tailwind orange-700, the swatch's light-mode shade
    await expect.poll(() => bg(page, newQuoteButton)).toMatch(/0\.553 0\.195 38\.402|\(0\.553 0\.15/)
    await expect(page.getByRole('navigation', { name: 'Tabs' }).getByRole('link', { name: 'Today' })).toHaveCSS('color', orange)
    // Links and text buttons follow the brand too.
    await expect(page.getByRole('link', { name: 'All jobs ›' })).toHaveCSS('color', orange)
    await expect(page.getByRole('link', { name: 'All quotes ›' })).toHaveCSS('color', orange)
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Tabs' }).getByRole('link', { name: 'Today' })).toHaveCSS('color', orange)
  } finally {
    await page.goto('/settings')
    await page.locator('[data-brand="navy"]').click()
    await page.goto('/')
    await expect.poll(() => bg(page, newQuoteButton)).toBe(navy)
    await expect.poll(brand, { timeout: 15_000 }).toBe('navy')
  }
})
