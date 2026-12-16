// Mobile shell: tabs on a phone, sidebar on an iPad in landscape. Chromium's
// happy path does not repeat these; the WebKit device projects do.
import type { Page } from '@playwright/test'
import { test, expect, newQuote } from './fixtures'

async function contentBottom(page: Page) {
  return page.evaluate(() => {
    const kids = [...document.querySelectorAll('.page > *')].filter((e) => e.getBoundingClientRect().height > 0)
    return kids.at(-1)!.getBoundingClientRect().bottom
  })
}

test('nothing ends up hidden behind the tab bar or the quote editor’s Send / Present bar', { tag: '@iphone' }, async ({ page }) => {
  for (const path of ['/', '/quotes', '/more', '/settings']) {
    await page.goto(path)
    await expect(page.locator('h1').first()).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const bar = page.locator('nav.tabbar')
    await expect(bar).toBeVisible()
    await expect.poll(async () => {
      const top = (await bar.boundingBox())!.y
      return (await contentBottom(page)) - top
    }).toBeLessThanOrEqual(0)
  }
  await newQuote(page)
  const action = page.locator('.actionbar')
  await expect(action).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(async () => (await contentBottom(page)) - (await action.boundingBox())!.y).toBeLessThanOrEqual(0)
})

test('iPad landscape gets a sidebar instead of tabs', { tag: '@ipad' }, async ({ page }) => {
  await page.setViewportSize({ width: 1194, height: 834 })
  await page.goto('/jobs')
  const side = page.getByRole('complementary', { name: 'Main menu' })
  await expect(side).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeHidden()
  await expect(side.getByRole('link', { name: 'Jobs' })).toHaveAttribute('aria-current', 'page')
  for (const name of ['Today', 'Quotes', 'Customers', 'Pricebook', 'Team', 'Settings']) await expect(side.getByRole('link', { name })).toBeVisible()
  const s = (await side.boundingBox())!, h = (await page.locator('h1').first().boundingBox())!
  expect(h.x).toBeGreaterThanOrEqual(s.x + s.width)
})

test('the first tab switch leaves page containers without a focus frame', { tag: '@iphone' }, async ({ page }) => {
  for (const path of ['/', '/quotes', '/jobs', '/customers', '/more']) {
    await page.goto(path === '/' ? '/more' : '/')
    await page.locator(`nav.tabbar a[href="${path}"]`).tap()
    await expect(page).toHaveURL(path)
    await expect(page.locator('.main .page').first()).toBeVisible()

    await page.keyboard.press('Tab')
    // Exercise the focus state even when the browser leaves focus on the link.
    const framed = await page.locator('.main .page').first().evaluate((panel) => {
      const outlined = []
      for (let el: HTMLElement | null = panel as HTMLElement; el; el = el.parentElement) {
        const previous = el.getAttribute('tabindex')
        el.tabIndex = -1
        el.focus({ preventScroll: true })
        if (getComputedStyle(el).outlineStyle !== 'none') outlined.push(el.id || el.className || el.tagName)
        if (previous === null) el.removeAttribute('tabindex')
        else el.setAttribute('tabindex', previous)
      }
      return outlined
    })
    expect(framed).toEqual([])
  }
})
