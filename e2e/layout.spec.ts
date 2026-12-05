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

for (const path of ['/', '/customers', '/pricebook', '/pricebook?tab=templates', '/settings', '/team', '/deleted']) {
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

test('invoice balance stays clear of a right-edge floating button', async ({ page }) => {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Layout Customer')
  await page.getByPlaceholder(/Broken spring/).fill('Spring replacement')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Spring')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('1249')
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page.getByTestId('balance-row')).toHaveText('$1,249')

  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const balance = page.getByTestId('balance-row')
    await balance.evaluate((el) => {
      window.scrollBy(0, el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2 - (innerHeight - 48))
    })
    const box = (await balance.boundingBox())!
    expect(box.x + box.width, `${width}px balance reaches the floating button`).toBeLessThanOrEqual(width - 80)
    const o = await overflow(page)
    expect(o.sideways, `${width}px scrolls sideways by ${o.sideways}px`).toBeLessThanOrEqual(1)
    expect(o.off).toEqual([])
  }
})
