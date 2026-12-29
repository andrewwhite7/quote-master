// Assertion-based visual gate: overflow, viewport-edge collisions, and axe
// color-contrast. Screenshots are artifacts for reviewers, not pixel baselines.
import { mkdirSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { test, expect, newQuote, confirmClosedDay } from './fixtures'

const OUT = process.env.VISUAL_GATE_DIR || 'test-results/visual-gate'
const VIEWPORTS = [
  { name: 'iphone', width: 390, height: 844 },
  { name: 'ipad-portrait', width: 820, height: 1180 },
  { name: 'ipad-landscape', width: 1180, height: 820 },
  { name: 'desktop', width: 1440, height: 900 },
] as const
const SCHEMES = ['light', 'dark'] as const

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function setScheme(page: Page, scheme: 'light' | 'dark') {
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: scheme === 'dark' ? 'Dark' : 'Light', exact: true }).click()
  if (scheme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/)
  else await expect(page.locator('html')).not.toHaveClass(/dark/)
}

async function overflowReport(page: Page) {
  return page.evaluate(() => {
    const W = document.documentElement.clientWidth
    const H = document.documentElement.clientHeight
    const docOverflow = Math.max(0, document.documentElement.scrollWidth - W)
    const clippedByScroller = (el: HTMLElement) => {
      let parent = el.parentElement
      while (parent && parent !== document.body) {
        const overflowX = getComputedStyle(parent).overflowX
        if (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'hidden' || overflowX === 'clip') {
          const box = parent.getBoundingClientRect()
          // Intentional horizontal scrollers (quote filters) and clipped swipe
          // actions may extend past the viewport; the clip box itself must not.
          if (box.left >= -1 && box.right <= W + 1) return true
        }
        parent = parent.parentElement
      }
      return false
    }
    const offenders: string[] = []
    for (const node of document.querySelectorAll('body *')) {
      const el = node as HTMLElement
      const style = getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
      const r = el.getBoundingClientRect()
      if (r.width < 2 || r.height < 2) continue
      if (r.bottom < 0 || r.top > H) continue
      if ((r.right > W + 1 || r.left < -1) && !clippedByScroller(el)) {
        const name = el.getAttribute('data-testid') || el.className?.toString().slice(0, 40) || el.tagName
        offenders.push(`${name} left=${Math.round(r.left)} right=${Math.round(r.right)}`)
        if (offenders.length >= 8) break
      }
    }
    return { docOverflow, offenders }
  })
}

test('visual gate: key pages at phone, iPad, and desktop in both themes', { tag: '@visual' }, async ({ page }) => {
  test.setTimeout(240_000)
  mkdirSync(OUT, { recursive: true })

  const quoteId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Jordan Example')
  await page.getByPlaceholder('jane@email.com').fill('jordan@example.com')
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible()

  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Jordan Example')
  await page.getByPlaceholder('469-555-0100').fill('214-555-0100')
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX')
  await page.getByPlaceholder(/Broken spring/).fill('Broken torsion spring')
  await page.getByTestId('job-form-notes').fill('Gate code 4411. Park on the street. Dog in the backyard. Call when 10 minutes out. '.repeat(8).trim())
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Torsion spring pair')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('400')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!

  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)

  const pages: { name: string, path: string, ready: () => Promise<void> }[] = [
    { name: 'today', path: '/', ready: async () => { await expect(page.getByRole('heading', { name: /Today|My Day/ })).toBeVisible() } },
    { name: 'quotes', path: '/quotes', ready: async () => { await expect(page.getByRole('heading', { name: 'Quotes', exact: true })).toBeVisible() } },
    { name: 'jobs', path: '/jobs', ready: async () => { await expect(page.getByRole('heading', { name: 'Jobs', exact: true })).toBeVisible() } },
    { name: 'job', path: `/jobs/${jobId}`, ready: async () => { await expect(page.getByText('Jordan Example').first()).toBeVisible() } },
    { name: 'customers', path: '/customers', ready: async () => { await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible() } },
    { name: 'invoices', path: '/invoices', ready: async () => { await expect(page.getByRole('heading', { name: 'Invoices', exact: true })).toBeVisible() } },
    { name: 'present', path: `/q/${quoteId}/present`, ready: async () => { await expect(page.locator('.slide, .walk-nav, h1').first()).toBeVisible() } },
  ]

  for (const scheme of SCHEMES) {
    await page.setViewportSize({ width: 820, height: 1180 })
    await setScheme(page, scheme)
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      for (const target of pages) {
        await page.goto(target.path)
        await target.ready()
        const shot = `${OUT}/${scheme}-${vp.name}-${target.name}.png`
        await page.screenshot({ path: shot, fullPage: false })

        const overflow = await overflowReport(page)
        expect(overflow.docOverflow, `${scheme} ${vp.name} ${target.name} horizontal overflow`).toBeLessThanOrEqual(1)
        expect(overflow.offenders, `${scheme} ${vp.name} ${target.name} viewport edge`).toEqual([])

        const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze()
        const contrast = axe.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary || ''}`))
        expect(contrast, `${scheme} ${vp.name} ${target.name} contrast`).toEqual([])
      }
    }
  }
})
