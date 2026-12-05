// The design-system foundation: Nuxt UI renders in our theme, and icons come
// from the app bundle (never the Iconify API), so they work with no signal.
import type { Locator } from '@playwright/test'
import { test, expect } from './fixtures'

/** Icons render as CSS-masked spans: drawn only if the icon's shape is in the page's CSS. */
const drawnIcons = (scope: Locator) => scope.locator('.iconify').evaluateAll((els) =>
  els.filter((el) => { const st = getComputedStyle(el); return (st.maskImage || st.webkitMaskImage || 'none') !== 'none' && el.getBoundingClientRect().width > 0 }).length)

test('style guide renders Nuxt UI with bundled icons, online and offline', async ({ page, context }) => {
  const iconApi: string[] = []
  page.on('request', (r) => { if (/iconify|api\.simplesvg|api\.unisvg/.test(r.url())) iconApi.push(r.url()) })

  await page.goto('/design-system')
  await expect(page.getByRole('heading', { name: 'Design system' })).toBeVisible()
  // Status badges show an icon and a word.
  const paid = page.getByLabel('light mode').getByText('Part paid')
  await expect(paid).toBeVisible()
  expect(await drawnIcons(page.getByLabel('light mode'))).toBeGreaterThan(10)

  // Brand: the primary button follows the picked swatch, then goes back on leaving.
  const present = page.getByLabel('light mode').getByRole('button', { name: 'Present' })
  const navy = 'rgb(27, 58, 92)' // True Safe #1B3A5C
  await expect.poll(() => present.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(navy)
  await page.locator('[data-brand="orange"]').click()
  await expect.poll(() => present.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(navy)
  await page.goto('/settings')
  await page.goto('/design-system')
  await expect.poll(() => page.getByLabel('light mode').getByRole('button', { name: 'Present' }).evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(navy)

  // Offline, from the app's offline cache: icons still draw.
  await page.evaluate(() => navigator.serviceWorker?.ready)
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Design system' })).toBeVisible()
  expect(await drawnIcons(page.getByLabel('dark mode'))).toBeGreaterThan(10)
  await context.setOffline(false)

  expect(iconApi).toEqual([])
})

test('navy brand buttons use True Safe’s #1B3A5C with white text', async ({ page }) => {
  await page.goto('/design-system')
  const present = page.getByLabel('light mode').getByRole('button', { name: 'Present' })
  await expect.poll(() => present.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(27, 58, 92)')
  expect(await present.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(255, 255, 255)')
})
