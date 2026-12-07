// Every screen fits the device: no sideways scrolling, nothing off the edge,
// buttons big enough for a finger. Runs on both the iPad and iPhone projects.
import type { Page } from '@playwright/test'
import { test, expect, newQuote } from './fixtures'

async function overflow(page: Page) {
  return page.evaluate(() => {
    const W = innerWidth
    const inScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p)
        if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth) return true
      }
      return false
    }
    const off = [...document.querySelectorAll('body *')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > W + 1 && !inScroller(el) })
      .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
    return { sideways: document.documentElement.scrollWidth - W, off: [...new Set(off)].slice(0, 5) }
  })
}

for (const path of ['/', '/quotes', '/more', '/customers', '/pricebook', '/pricebook?tab=templates', '/settings', '/team', '/deleted']) {
  test(`${path} fits the screen`, async ({ page }) => {
    await page.goto(path)
    await expect(page.locator('h1').first()).toBeVisible()
    const o = await overflow(page)
    expect(o.sideways, `scrolls sideways by ${o.sideways}px`).toBeLessThanOrEqual(1)
    expect(o.off).toEqual([])
  })
}

test('quote editor with a very long option name fits', async ({ page }) => {
  await newQuote(page)
  await page.locator('.opt-ed .summary').first().click()
  await page.getByPlaceholder('e.g. Protect').fill('Bobs Premium Garage Door Piece of Mind package with everything included')
  const o = await overflow(page)
  expect(o.sideways).toBeLessThanOrEqual(1)
  expect(o.off).toEqual([])
})

test('presenting: every option card stays inside the screen, even with a long name', async ({ page }) => {
  const id = await newQuote(page)
  await page.locator('.opt-ed .summary').first().click()
  await page.getByPlaceholder('e.g. Protect').fill('Bobs Premium Garage Door Piece of Mind package')
  await page.goto(`/q/${id}/present`)
  const slides = page.locator('.slide')
  await expect(slides.first()).toBeVisible()
  for (const s of await slides.all()) {
    const [sb, cb] = await Promise.all([s.boundingBox(), s.locator('.big').boundingBox()])
    expect(cb!.width).toBeLessThanOrEqual(sb!.width + 1)
  }
  await page.getByRole('button', { name: /See all/ }).click()
  for (const card of await page.locator('.opt').all()) {
    const inner = await card.evaluate((c) => [...c.querySelectorAll('*')].some((e) => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1))
    expect(inner).toBe(false)
  }
})

// Equal-height walkthrough cards used to stretch "Choose this option" with the
// card. It stays a normal button: at most 64px, same height on every option.
test('presenting: Choose this option stays at most 64px tall', async ({ page }) => {
  const id = await newQuote(page)
  await page.goto(`/q/${id}/present`)
  const cards = page.locator('.slide .big')
  await expect(cards.first().getByRole('button', { name: 'Choose this option' })).toBeVisible()
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const heights = await cards.evaluateAll((els) => els.map((card) => {
      const btn = card.querySelector('button.take')!
      return btn.getBoundingClientRect().height
    }))
    expect(heights.length, `options at ${width}px`).toBeGreaterThan(1)
    for (const h of heights) {
      expect(h, `button height at ${width}px`).toBeGreaterThanOrEqual(44)
      expect(h, `button height at ${width}px`).toBeLessThanOrEqual(64)
    }
    expect(Math.max(...heights) - Math.min(...heights), `button heights differ at ${width}px`).toBeLessThanOrEqual(1)
  }
})

test('iPad: one option at a time fits without scrolling', async ({ page }, info) => {
  test.skip(info.project.name !== 'iPad', 'phones may scroll a long option')
  const id = await newQuote(page)
  await page.goto(`/q/${id}/present`)
  const card = await page.locator('.slide .big').first().boundingBox()
  const nav = await page.locator('.walk-nav').boundingBox()
  expect(card!.y + card!.height).toBeLessThanOrEqual(nav!.y + 1)
})

test('main buttons are at least 40px for fingers', async ({ page }) => {
  await page.goto('/')
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a.btn, .tab')]
    .map((e) => ({ e, r: e.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && (r.width < 40 || r.height < 40))
    .map(({ e, r }) => `${(e.textContent || '').trim().slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`))
  expect(small).toEqual([])
})

// Option card: nothing wider than the card, and the line name keeps its width.
for (const width of [375, 768, 1280]) {
  test(`option card has no horizontal overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await newQuote(page)
    await page.locator('.opt-ed .summary').first().click()
    await page.getByPlaceholder('e.g. Protect').fill('Bobs Premium Garage Door Piece of Mind package with everything included')
    await page.getByRole('group', { name: 'Warranty' }).getByRole('button', { name: 'Custom…' }).click()
    await page.getByPlaceholder('e.g. 5-year spring warranty').fill('Lifetime on springs and rollers; 5-year on cables, drums and bearings; 1-year labor')
    const card = page.locator('.opt-ed').first()
    const m = await card.evaluate((c) => ({
      card: c.scrollWidth - c.clientWidth,
      inner: [...c.querySelectorAll('.body *')].filter((e) => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1).length,
    }))
    expect(m.card).toBeLessThanOrEqual(0)
    expect(m.inner).toBe(0)
    const name = card.locator('.item .iname').first()
    const [nb, ib] = await Promise.all([name.boundingBox(), card.locator('.item').first().boundingBox()])
    expect(nb!.width).toBeGreaterThan(ib!.width * 0.6)
  })
}
