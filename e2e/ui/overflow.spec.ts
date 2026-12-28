// Layout only. The app is opened offline from a cached membership and a quote
// already on the device, and every request that is not the local server is
// refused. No Supabase company is created.
import { test, expect, type Page } from '@playwright/test'

const ORG = 'ui-org'
const quoteId = 'q-ui'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: ORG,
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const quote = {
  id: quoteId,
  number: 1001,
  status: 'draft',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  customer: { name: 'Jordan Example', phone: '', email: '', address: '' },
  title: 'Spring replacement',
  note: '',
  showItems: true,
  addOns: [],
  options: [{
    id: 'o1',
    tier: 'Better',
    name: 'Bobs Premium Garage Door Piece of Mind package with everything included',
    features: ['Includes haul-away'],
    warranty: 'Lifetime on springs and rollers; 5-year on cables, drums and bearings; 1-year labor',
    items: [{ id: 'i1', name: 'High-Cycle Springs - Pair', qty: 1, price: 799, cost: 100 }],
  }],
}

const PAGES = ['/', '/quotes', '/jobs', '/jobs/j-ui', '/customers', '/reports', '/more', '/settings', '/team', '/invoices']
const WIDTHS = [375, 768, 1280]
const HEIGHTS: Record<number, number> = { 375: 812, 768: 800, 1280: 800 }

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

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ membership: m, quote: q }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([{
      id: 'j-ui',
      createdAt: '2026-12-01T12:00:00.000Z',
      updatedAt: '2026-12-01T12:00:00.000Z',
      status: 'in_progress',
      customer: { name: 'Jordan Example With A Very Long Customer Name', phone: '2145550100', email: 'jordan@example.com', address: '123 North Garland Avenue' },
      customerId: 'c-ui',
      serviceAddress: '123 North Garland Avenue, Garland, Texas 75040',
      description: 'Replace the springs and the cables',
      items: [],
      scheduledDate: '2026-12-16',
      arrivalWindow: '8–10 AM',
      assigneeId: '',
      assigneeName: 'Alex Rivera',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([{
      id: 'c-ui', name: 'Jordan Example With A Very Long Customer Name', phone: '2145550100',
      email: 'jordan@example.com', address: '123 North Garland Avenue, Garland, Texas 75040', notes: '',
    }]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1002, nextInvoiceNumber: 1001,
    }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { membership, quote })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
  await page.route('**/api/reports/summary**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      month: '2026-12', timeZone: 'UTC', sent: 15, approved: 6, declined: 1, expired: 0, open: 8,
      closeRate: 0.4, soldCount: 10, totalSold: 9461.99, averageTicket: 946.2,
      optionMix: {
        good: { count: 1, share: 0.1 }, better: { count: 8, share: 0.8 },
        best: { count: 1, share: 0.1 }, other: { count: 0, share: 0 },
        targets: { good: 0.15, better: 0.74, best: 0.11 },
      },
      empty: false,
      techs: [{
        techId: 'tech-a', name: 'Alex Rivera With A Long Technician Name', sent: 8, approved: 4, closeRate: 0.5,
        revenue: 6200, soldCount: 6, averageTicket: 1033.33, jobsDone: 7,
        avgTimeMs: 45 * 60_000, avgTimeLabel: '45m',
      }],
    }),
  }))
})

test('key pages and the option card do not overflow at 375, 768, and 1280', async ({ page }) => {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: HEIGHTS[width] ?? 800 })
    for (const path of PAGES) {
      await page.goto(path)
      await expect(page.locator('h1').first()).toBeVisible()
      // document.scrollWidth is not a Chromium property. The scrollbar uses the
      // scrolling element (the document element).
      const fit = await page.evaluate(() => {
        const scrolling = document.scrollingElement ?? document.documentElement
        return scrolling.scrollWidth <= window.innerWidth
      })
      expect(fit, `${path} at ${width}px document scroll width exceeds the viewport`).toBe(true)
      const o = await overflow(page)
      expect(o.sideways, `${path} at ${width}px scrolls by ${o.sideways}`).toBeLessThanOrEqual(1)
      expect(o.off, `${path} at ${width}px`).toEqual([])
    }
    await page.goto(`/q/${quoteId}`)
    await expect(page.getByRole('heading', { name: /Quote #1001/ })).toBeVisible()
    const card = page.locator('.opt-ed').first()
    await card.locator('.summary').click()
    await expect(card.getByPlaceholder('e.g. Protect')).toBeVisible()
    const m = await card.evaluate((c) => ({
      card: c.scrollWidth - c.clientWidth,
      inner: [...c.querySelectorAll('.body *')].filter((e) => e.getBoundingClientRect().right > c.getBoundingClientRect().right + 1).length,
    }))
    expect(m.card, `option card at ${width}px`).toBeLessThanOrEqual(0)
    expect(m.inner, `option card contents at ${width}px`).toBe(0)
  }
})
