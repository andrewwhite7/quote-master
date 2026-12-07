// Device fit checks. Chromium covers the flows; these run on the WebKit device projects.
import { test, expect, newQuote } from './fixtures'

test('iPad: one option at a time fits without scrolling', { tag: '@ipad' }, async ({ page }) => {
  const id = await newQuote(page)
  await page.goto(`/q/${id}/present`)
  const card = page.locator('.slide .big').first()
  const nav = page.locator('.walk-nav')
  await expect(card).toBeVisible()
  await expect(nav).toBeVisible()
  const cardBox = (await card.boundingBox())!
  const navBox = (await nav.boundingBox())!
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(navBox.y + 1)
})

test('main buttons are at least 40px for fingers', { tag: '@iphone' }, async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeVisible()
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a.btn, .tab')]
    .map((e) => ({ e, r: e.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.width < 40 || r.height < 40))
    .map(({ e, r }) => `${(e.textContent || '').trim().slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`))
  expect(small).toEqual([])
})
