// Dec 25 design-pass fixes: dark-mode Jobs badge contrast, customer financing
// copy, tap targets, financing terms, sidebar name, quote bar, search, swipe hint.
// Mocked UI only: membership and records stay on the device. No Supabase company.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'Sandbox Garage Doors',
  role: 'owner' as const,
  displayName: 'Owner',
}

const quote = {
  id: 'q-ui',
  number: 1001,
  status: 'sent',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  title: 'Spring replacement',
  note: '',
  showItems: false,
  addOns: [],
  options: [
    {
      id: 'good',
      tier: 'Good',
      name: 'Standard',
      features: ['Gets the door moving'],
      items: [{ id: 'i1', name: 'Standard Springs - Pair', qty: 1, price: 799 }],
    },
    {
      id: 'better',
      tier: 'Better',
      name: 'High-Cycle',
      badge: 'Most popular',
      features: ['Quiet drive'],
      items: [{ id: 'i2', name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }],
    },
  ],
}

const job = {
  id: 'j-ui',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  status: 'scheduled',
  customer: { name: 'Jordan Example', phone: '2145550100', email: 'jordan@example.com', address: '1 Oak St' },
  customerId: 'c-ui',
  serviceAddress: '1 Oak St',
  description: 'Spring replacement',
  items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400, cost: 0 }],
  scheduledDate: '',
  arrivalWindow: '',
  assigneeId: '',
  assigneeName: '',
}

const customer = {
  id: 'c-ui',
  name: 'Jordan Example',
  phone: '2145550100',
  email: 'jordan@example.com',
  address: '1 Oak St',
  notes: '',
}

const sharedQuote = {
  v: 1,
  n: 1001,
  d: '2026-12-01T12:00:00.000Z',
  c: { name: 'Jordan Example', address: '1 Oak St' },
  t: 'Spring replacement',
  note: '',
  si: false,
  o: [
    { id: 'good', tier: 'Good', name: 'Standard', badge: '', features: ['Gets the door moving'], items: [{ name: 'Standard Springs - Pair', qty: 1, price: 799 }] },
    { id: 'better', tier: 'Better', name: 'High-Cycle', badge: 'Most popular', features: ['Quiet drive'], items: [{ name: 'High-Cycle Springs - Pair', qty: 1, price: 1149 }] },
  ],
  a: [],
  b: {
    businessName: 'Sandbox Garage Doors',
    phone: '469-555-0100',
    email: '',
    website: '',
    license: '',
    validDays: 30,
    terms: 'Installation included.',
    preparedBy: '',
    rating: '',
    reviewCount: '',
    presentOrder: 'high-low',
  },
  previewMonths: 36,
  previewApr: 9.9,
}

function parseRgb(color: string) {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (!m) return null
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) }
}

async function resolvedPair(page: Page, locator: ReturnType<Page['locator']>) {
  return locator.evaluate((el) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')!
    const pixel = (color: string, under = '#ffffff') => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = under
      ctx.fillRect(0, 0, 1, 1)
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      const d = ctx.getImageData(0, 0, 1, 1).data
      return `rgb(${d[0]}, ${d[1]}, ${d[2]})`
    }
    let under = '#ffffff'
    let node: HTMLElement | null = el.parentElement
    while (node) {
      const bg = getComputedStyle(node).backgroundColor
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        under = pixel(bg, under)
        break
      }
      node = node.parentElement
    }
    const background = pixel(getComputedStyle(el).backgroundColor, under)
    const textEl = (el.querySelector('span, .truncate') as HTMLElement | null) ?? el
    return { color: pixel(getComputedStyle(textEl).color, background), background }
  })
}

function relLum({ r, g, b }: { r: number, g: number, b: number }) {
  const lin = [r, g, b].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!
}

function contrast(fg: string, bg: string) {
  const a = parseRgb(fg)
  const b = parseRgb(bg)
  if (!a || !b) return 0
  const L1 = relLum(a)
  const L2 = relLum(b)
  const [hi, lo] = L1 > L2 ? [L1, L2] : [L2, L1]
  return (hi + 0.05) / (lo + 0.05)
}

async function seed(page: Page, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, q, j, c, mode }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([c]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'Sandbox Garage Doors',
      phone: '469-555-0100',
      validDays: 30,
      closedDays: [0],
      nextNumber: 1002,
      nextInvoiceNumber: 1001,
      showFinancing: true,
      financingTerm: 36,
      financingApr: 9.9,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, q: quote, j: job, c: customer, mode: scheme })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

async function stubPublicQuote(page: Page) {
  await page.route('**/api/public/q/**', (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        quote: sharedQuote,
        hash: 'testhash',
        approved: null,
        deposit: null,
        handoff: null,
        declined: false,
        superseded: false,
        expiresAt: '2026-12-31T00:00:00.000Z',
        expired: false,
      }),
    })
  })
}

async function overflow(page: Page) {
  return page.evaluate(() => {
    const W = innerWidth
    const scrolling = document.scrollingElement ?? document.documentElement
    return scrolling.scrollWidth - W
  })
}

async function tapHeight(page: Page, locator: ReturnType<Page['getByRole']> | ReturnType<Page['locator']>) {
  const box = await locator.boundingBox()
  expect(box, 'tap target is on screen').toBeTruthy()
  return box!.height
}

test('dark-mode Jobs badges meet WCAG AA contrast', async ({ page }) => {
  await seed(page, 'dark')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/jobs')
  await expect(page.locator('html')).toHaveClass(/dark/)
  const tab = page.getByTestId('jobs-badge')
  await expect(tab).toHaveText('1')
  const tabColors = await tab.evaluate((el) => {
    const s = getComputedStyle(el)
    return { color: s.color, background: s.backgroundColor }
  })
  expect(contrast(tabColors.color, tabColors.background), 'tab badge contrast').toBeGreaterThanOrEqual(4.5)

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/jobs')
  const side = page.getByTestId('jobs-badge-side')
  await expect(side).toHaveText('1')
  const sideColors = await side.evaluate((el) => {
    const s = getComputedStyle(el)
    return { color: s.color, background: s.backgroundColor }
  })
  expect(contrast(sideColors.color, sideColors.background), 'sidebar badge contrast').toBeGreaterThanOrEqual(4.5)
})

test('light-mode Jobs badges keep passing contrast', async ({ page }) => {
  await seed(page, 'light')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/jobs')
  const tab = page.getByTestId('jobs-badge')
  await expect(tab).toBeVisible()
  const colors = await tab.evaluate((el) => {
    const s = getComputedStyle(el)
    return { color: s.color, background: s.backgroundColor }
  })
  expect(contrast(colors.color, colors.background), 'light tab badge contrast').toBeGreaterThanOrEqual(4.5)
})

test('customer quote and Present Mode financing notes never name a provider', async ({ page }) => {
  await seed(page)
  await stubPublicQuote(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/s/abcdefghijklmnopqrst')
  await expect(page.getByText('Actual terms set by the financing provider after approval.')).toBeVisible()
  await expect(page.getByText(/Wisetack/)).toHaveCount(0)

  await page.goto('/q/q-ui/present')
  await expect(page.getByText('Actual terms set by the financing provider after approval.')).toBeVisible()
  await expect(page.getByText(/Wisetack/)).toHaveCount(0)
})

test('status, back, and header actions stay at least 44px at 375px', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })

  await page.goto('/q/q-ui')
  await expect(page.getByRole('heading', { name: /Quote #1001/ })).toBeVisible()
  expect(await tapHeight(page, page.getByRole('link', { name: 'Quotes' }))).toBeGreaterThanOrEqual(44)
  expect(await tapHeight(page, page.getByRole('button', { name: 'Mark approved', exact: true }))).toBeGreaterThanOrEqual(44)
  expect(await tapHeight(page, page.getByRole('button', { name: 'Mark declined', exact: true }))).toBeGreaterThanOrEqual(44)
  expect(await tapHeight(page, page.getByRole('button', { name: 'Back to draft', exact: true }))).toBeGreaterThanOrEqual(44)

  await page.goto('/jobs/j-ui')
  await expect(page.getByRole('heading', { name: 'Jordan Example' })).toBeVisible()
  expect(await tapHeight(page, page.getByRole('link', { name: 'Jobs' }))).toBeGreaterThanOrEqual(44)
  expect(await tapHeight(page, page.getByRole('button', { name: 'Change status' }))).toBeGreaterThanOrEqual(44)

  await page.goto('/quotes')
  expect(await tapHeight(page, page.getByRole('button', { name: 'New quote' }))).toBeGreaterThanOrEqual(44)
  await page.goto('/jobs')
  expect(await tapHeight(page, page.getByRole('link', { name: 'New job' }))).toBeGreaterThanOrEqual(44)
  await page.goto('/customers')
  expect(await tapHeight(page, page.getByRole('button', { name: 'Customer', exact: true }))).toBeGreaterThanOrEqual(44)

  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('financing term buttons stay on one row at 375px', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/settings')
  const group = page.getByRole('group', { name: 'Preview term (months)' })
  await expect(group).toBeVisible()
  const boxes = await group.getByRole('button').evaluateAll((els) => els.map((e) => {
    const r = e.getBoundingClientRect()
    return { top: Math.round(r.top), height: Math.round(r.height), label: (e.textContent || '').trim() }
  }))
  expect(boxes.map((b) => b.label)).toEqual(['12', '24', '36', '48', '60'])
  expect(new Set(boxes.map((b) => b.top)).size, 'term buttons share one row').toBe(1)
  expect(Math.min(...boxes.map((b) => b.height))).toBeGreaterThanOrEqual(44)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('desktop sidebar shows a two-line company name at 1280px', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const name = page.locator('.sb-name')
  await expect(name).toHaveText('Sandbox Garage Doors')
  const metrics = await name.evaluate((el) => {
    const s = getComputedStyle(el)
    return {
      clamp: s.webkitLineClamp || s.getPropertyValue('-webkit-line-clamp'),
      whiteSpace: s.whiteSpace,
      height: el.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(s.lineHeight),
    }
  })
  expect(metrics.whiteSpace).not.toBe('nowrap')
  expect(metrics.clamp === '2' || metrics.height > metrics.lineHeight + 1).toBe(true)
  expect(metrics.height).toBeGreaterThan(metrics.lineHeight + 1)
  const clipped = await name.evaluate((el) => el.scrollHeight > el.clientHeight + 1)
  expect(clipped, 'full company name fits in two lines').toBe(false)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('customer quote bar says Pick an option at 375px', async ({ page }) => {
  await seed(page)
  await stubPublicQuote(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/s/abcdefghijklmnopqrst')
  const label = page.locator('.bar-label')
  await expect(label).toHaveText('Pick an option')
  const box = await label.boundingBox()
  expect(box!.height, 'bar label stays on one line').toBeLessThan(28)
  const clipped = await label.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(clipped, 'Pick an option is fully visible beside Decline').toBe(false)
  await expect(page.getByRole('button', { name: 'Decline' })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('Today search placeholder fits at 375px', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const search = page.getByTestId('global-search')
  await expect(search).toBeVisible()
  expect(await tapHeight(page, search)).toBeGreaterThanOrEqual(44)
  const box = await search.boundingBox()
  expect(box!.width).toBeGreaterThanOrEqual(44)
  expect(await overflow(page)).toBeLessThanOrEqual(1)

  await page.setViewportSize({ width: 768, height: 1024 })
  await page.goto('/')
  const ph = page.locator('.search-ph')
  await expect(ph).toHaveText('Search customers, quotes, jobs')
  const clipped = await ph.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  expect(clipped, 'search placeholder is not truncated').toBe(false)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('customer swipe hint stays on touch and hides for a fine pointer', async ({ page, browser }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/customers')
  await expect(page.getByText('Swipe left on a customer to delete. Their quotes are kept.')).toBeVisible()

  const desktop = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    hasTouch: false,
    isMobile: false,
  })
  const desk = await desktop.newPage()
  await seed(desk)
  await desk.goto('/customers')
  await expect(desk.getByRole('heading', { name: 'Customers' })).toBeVisible()
  await expect(desk.getByText('Swipe left on a customer to delete. Their quotes are kept.')).toBeHidden()
  expect(await overflow(desk)).toBeLessThanOrEqual(1)
  await desktop.close()
})

test('present mode and customer quote stay usable at 375, 768, and 1280 in light and dark', async ({ page }) => {
  test.setTimeout(120_000)
  await stubPublicQuote(page)
  for (const scheme of ['light', 'dark'] as const) {
    await seed(page, scheme)
    for (const width of [375, 768, 1280]) {
      await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 })
      for (const path of ['/q/q-ui/present', '/s/abcdefghijklmnopqrst']) {
        await page.goto(path)
        await expect(page.locator('article:visible, .bar-label:visible').first()).toBeVisible()
        expect(await overflow(page), `${path} ${scheme} ${width}px`).toBeLessThanOrEqual(1)
      }

      await page.goto('/s/abcdefghijklmnopqrst')
      await page.locator('article.opt').first().click()
      const dock = page.getByTestId('transaction-dock')
      await expect(dock).toBeVisible()
      const dockColors = await dock.evaluate((el) => {
        const total = el.querySelector('.bar-total, .bar-label') as HTMLElement
        const cta = el.querySelector('.bar-cta') as HTMLElement
        const ts = getComputedStyle(total)
        const cs = getComputedStyle(cta)
        const ds = getComputedStyle(el)
        return {
          total: { color: ts.color, background: ds.backgroundColor },
          cta: { color: cs.color, background: cs.backgroundColor },
        }
      })
      expect(contrast(dockColors.total.color, dockColors.total.background), `dock total ${scheme} ${width}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(dockColors.cta.color, dockColors.cta.background), `dock CTA ${scheme} ${width}`).toBeGreaterThanOrEqual(4.5)
      expect(await tapHeight(page, page.locator('.bar-cta'))).toBeGreaterThanOrEqual(44)

      await page.goto('/q/q-ui/present')
      const compare = page.getByRole('button', { name: /Compare all|See all/ })
      if (await compare.isVisible()) await compare.click()
      const rec = page.getByTestId('recommended-card').first()
      if (await rec.count()) {
        const recColors = await rec.evaluate((el) => {
          const pillEl = el.querySelector('.rec-pill') as HTMLElement | null
          if (!pillEl) return null
          const s = getComputedStyle(pillEl)
          return { color: s.color, background: s.backgroundColor }
        })
        if (recColors) expect(contrast(recColors.color, recColors.background), `recommended pill ${scheme} ${width}`).toBeGreaterThanOrEqual(4.5)
      }
      const taps = page.locator('.doc button:visible, .mode-switch button:visible, .bar-cta:visible')
      const n = await taps.count()
      for (let i = 0; i < n; i++) {
        const box = await taps.nth(i).boundingBox()
        if (!box || box.width === 0) continue
        expect(box.height, `tap ${scheme} ${width} #${i}`).toBeGreaterThanOrEqual(44)
      }
    }
  }
})

test('customer quote dock stays compact and unoverlapped at 320px and 375px', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page)
  await stubPublicQuote(page)
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 812 })
    await page.goto('/s/abcdefghijklmnopqrst')
    const dock = page.getByTestId('transaction-dock')
    await expect(dock).toBeVisible()
    await expect(page.locator('.bar-label')).toHaveText('Pick an option')

    const assertDock = async (label: string) => {
      const metrics = await dock.evaluate((el) => {
        const summary = el.querySelector('.bar-text') as HTMLElement
        const decline = el.querySelector('.bar-decline') as HTMLElement | null
        const cta = el.querySelector('.bar-cta') as HTMLElement
        const box = (node: HTMLElement) => {
          const r = node.getBoundingClientRect()
          return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }
        }
        const overlap = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) =>
          a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y
        const s = box(summary)
        const c = box(cta)
        const d = decline ? box(decline) : null
        return {
          height: el.getBoundingClientRect().height,
          summaryCta: overlap(s, c),
          summaryDecline: d ? overlap(s, d) : false,
          declineCta: d ? overlap(d, c) : false,
        }
      })
      expect(metrics.height, `${label} dock height at ${width}px`).toBeLessThanOrEqual(140)
      expect(metrics.summaryCta, `${label} summary overlaps CTA at ${width}px`).toBe(false)
      expect(metrics.summaryDecline, `${label} summary overlaps Decline at ${width}px`).toBe(false)
      expect(metrics.declineCta, `${label} Decline overlaps CTA at ${width}px`).toBe(false)
    }

    await assertDock('unselected')
    await page.locator('article.opt').first().click()
    await expect(page.locator('.bar-total')).toBeVisible()
    await assertDock('selected')
    expect(await overflow(page), `/s/ at ${width}px`).toBeLessThanOrEqual(1)
  }
})

test('changed screens do not overflow at 375, 768, and 1280', async ({ page }) => {
  test.setTimeout(90_000)
  await seed(page)
  await stubPublicQuote(page)
  await stubReports(page)
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const path of ['/', '/quotes', '/jobs', '/jobs/j-ui', '/customers', '/reports', '/settings', '/q/q-ui', '/q/q-ui/present', '/s/abcdefghijklmnopqrst']) {
      await page.goto(path)
      await expect(page.locator('h1:visible, .bar-label:visible, article:visible').first()).toBeVisible()
      expect(await overflow(page), `${path} at ${width}px`).toBeLessThanOrEqual(1)
    }
  }
})

function todayKey() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function seedTodayJob(page: Page, scheme: 'light' | 'dark' = 'light', role: 'owner' | 'tech' = 'owner') {
  const member = { ...membership, role, displayName: role === 'tech' ? 'Tech' : 'Owner' }
  const liveJob = {
    ...job,
    status: 'in_progress',
    scheduledDate: todayKey(),
    arrivalWindow: '8–10 AM',
    serviceAddress: '1 Oak St, Garland, TX',
    assigneeId: member.userId,
    assigneeName: member.displayName,
    description: 'Spring replacement',
  }
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, q, j, c, mode }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([c]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'Sandbox Garage Doors',
      phone: '469-555-0100',
      validDays: 30,
      closedDays: [0],
      nextNumber: 1002,
      nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: member, q: quote, j: liveJob, c: customer, mode: scheme })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

test('Phase 2: Next Up stays above the fold at 375×812 for owners and techs', async ({ page }) => {
  test.setTimeout(90_000)
  for (const role of ['owner', 'tech'] as const) {
    await seedTodayJob(page, 'light', role)
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto('/')
    const next = page.getByTestId('next-up')
    await expect(next).toBeVisible()
    await expect(next.getByText('Jordan Example')).toBeVisible()
    await expect(next.getByText('1 Oak St, Garland, TX')).toBeVisible()
    await expect(next.getByText(/8:00|8–10 AM|8-10 AM/)).toBeVisible()
    const navigate = next.getByRole('link', { name: 'Navigate' })
    const call = next.getByRole('link', { name: 'Call' })
    await expect(navigate).toBeVisible()
    await expect(call).toBeVisible()
    for (const loc of [next.getByText('Jordan Example'), next.getByText('1 Oak St, Garland, TX'), navigate, call]) {
      const box = await loc.boundingBox()
      expect(box, `${role} next-up piece on screen`).toBeTruthy()
      expect(box!.y, `${role} top`).toBeGreaterThanOrEqual(0)
      expect(box!.y + box!.height, `${role} above the fold`).toBeLessThanOrEqual(812)
    }
    expect(await tapHeight(page, navigate)).toBeGreaterThanOrEqual(48)
    expect(await tapHeight(page, call)).toBeGreaterThanOrEqual(48)
    expect(await overflow(page)).toBeLessThanOrEqual(1)
  }
})

test('Phase 2: Today and Jobs stay unclipped with 44px targets in light and dark', async ({ page }) => {
  test.setTimeout(120_000)
  for (const scheme of ['light', 'dark'] as const) {
    await seedTodayJob(page, scheme, 'owner')
    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
      for (const path of ['/', '/jobs'] as const) {
        await page.goto(path)
        await expect(page.locator('h1:visible').first()).toBeVisible()
        const wide = await page.evaluate(() => {
          const scrolling = document.scrollingElement ?? document.documentElement
          return scrolling.scrollWidth <= innerWidth
        })
        expect(wide, `${path} ${scheme} ${width}px scrollWidth`).toBe(true)
        expect(await overflow(page), `${path} ${scheme} ${width}px`).toBeLessThanOrEqual(1)
      }

      await page.goto('/jobs')
      const pills = page.locator('.pills button:visible')
      const pillCount = await pills.count()
      for (let i = 0; i < pillCount; i++) {
        expect(await tapHeight(page, pills.nth(i)), `pill ${scheme} ${width} #${i}`).toBeGreaterThanOrEqual(44)
      }
      const search = page.locator('.jobs-search input, input[type="search"]').first()
      if (await search.count()) expect(await tapHeight(page, search)).toBeGreaterThanOrEqual(44)
      const row = page.locator('.job-row').first()
      await expect(row).toBeVisible()
      expect(await tapHeight(page, row)).toBeGreaterThanOrEqual(44)

      const badge = page.locator('.status-badge').first()
      if (await badge.count()) {
        const colors = await resolvedPair(page, badge)
        expect(contrast(colors.color, colors.background), `status badge ${scheme} ${width}`).toBeGreaterThanOrEqual(4.5)
      }

      await page.goto('/jobs/j-ui')
      const acts = page.getByTestId('job-field-actions').getByRole('link')
      await expect(acts.first()).toBeVisible()
      const actCount = await acts.count()
      expect(actCount).toBeGreaterThan(0)
      for (let i = 0; i < actCount; i++) {
        expect(await tapHeight(page, acts.nth(i)), `field action ${scheme} ${width} #${i}`).toBeGreaterThanOrEqual(48)
      }
      expect(await tapHeight(page, page.getByTestId('schedule-chip'))).toBeGreaterThanOrEqual(44)
    }
  }
})

test('Phase 2 QA: This month KPIs do not overlap at 768×800', async ({ page }) => {
  const member = membership
  const now = new Date().toISOString()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(({ m, q, j, c, paidAt }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.customers`, JSON.stringify([c]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.invoices`, JSON.stringify([
      {
        id: 'inv-paid', number: 1001, createdAt: paidAt, updatedAt: paidAt, status: 'paid',
        jobId: j.id, customer: j.customer, serviceAddress: j.serviceAddress, description: j.description,
        items: j.items, total: 12345.67,
        payments: [{ id: 'p1', amount: 12345.67, at: paidAt, method: 'cash' }],
        payment: { id: 'p1', amount: 12345.67, at: paidAt, method: 'cash' },
      },
      {
        id: 'inv-open', number: 1002, createdAt: paidAt, updatedAt: paidAt, status: 'unpaid',
        jobId: 'j-open', customer: j.customer, serviceAddress: j.serviceAddress, description: 'Open balance',
        items: j.items, total: 2890, payments: [],
      },
    ]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'Sandbox Garage Doors', phone: '469-555-0100', validDays: 30, closedDays: [0],
    }))
    localStorage.setItem('sf-color-mode', 'light')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
  }, { m: member, q: quote, j: job, c: customer, paidAt: now })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
  await page.setViewportSize({ width: 768, height: 800 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'This month' })).toBeVisible()
  await expect(page.locator('.tile .t-l')).toHaveCount(2)
  const cells = page.locator('.metrics .metric')
  await expect(cells).toHaveCount(3)
  const boxes = await cells.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    const value = el.querySelector('.t-n, .reports-title') as HTMLElement | null
    const vr = value?.getBoundingClientRect()
    return {
      x: r.x, y: r.y, r: r.right, b: r.bottom,
      vx: vr?.x ?? r.x, vy: vr?.y ?? r.y, vr: vr?.right ?? r.right, vb: vr?.bottom ?? r.bottom,
      text: (value?.textContent || '').trim(),
    }
  }))
  const overlap = (a: { x: number, y: number, r: number, b: number }, b: { x: number, y: number, r: number, b: number }) =>
    a.x < b.r - 0.5 && a.r > b.x + 0.5 && a.y < b.b - 0.5 && a.b > b.y + 0.5
  for (let i = 0; i < boxes.length; i++) {
    for (let k = i + 1; k < boxes.length; k++) {
      expect(overlap(boxes[i]!, boxes[k]!), `KPI cells ${i} and ${k} overlap`).toBe(false)
      expect(overlap(
        { x: boxes[i]!.vx, y: boxes[i]!.vy, r: boxes[i]!.vr, b: boxes[i]!.vb },
        { x: boxes[k]!.vx, y: boxes[k]!.vy, r: boxes[k]!.vr, b: boxes[k]!.vb },
      ), `KPI values ${boxes[i]!.text} and ${boxes[k]!.text} overlap`).toBe(false)
    }
  }
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

const reportsPayload = {
  month: '2026-12',
  timeZone: 'UTC',
  sent: 15,
  approved: 6,
  declined: 1,
  expired: 0,
  open: 8,
  closeRate: 0.4,
  soldCount: 10,
  totalSold: 9461.99,
  averageTicket: 946.2,
  optionMix: {
    good: { count: 1, share: 0.1 },
    better: { count: 8, share: 0.8 },
    best: { count: 1, share: 0.1 },
    other: { count: 0, share: 0 },
    targets: { good: 0.15, better: 0.74, best: 0.11 },
  },
  empty: false,
  techs: [
    {
      techId: 'tech-a', name: 'Alex Rivera With A Long Technician Name', sent: 8, approved: 4, closeRate: 0.5,
      revenue: 6200, soldCount: 6, averageTicket: 1033.33, jobsDone: 7,
      avgTimeMs: 45 * 60_000, avgTimeLabel: '45m',
    },
    {
      techId: '', name: 'Unassigned', sent: 2, approved: 0, closeRate: 0,
      revenue: 0, soldCount: 0, averageTicket: null, jobsDone: 1,
      avgTimeMs: null, avgTimeLabel: '—',
    },
  ],
}

async function stubReports(page: Page) {
  await page.route('**/api/reports/summary**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(reportsPayload),
  }))
}

test('Phase 3: tab bar stays 56px with 44px targets and a nowrap Jobs badge', async ({ page }) => {
  await seed(page)
  for (const width of [375, 768] as const) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
    await page.goto('/jobs')
    const bar = page.getByRole('navigation', { name: 'Tabs' })
    await expect(bar).toBeVisible()
    const metrics = await bar.evaluate((el) => {
      const s = getComputedStyle(el)
      return {
        height: el.getBoundingClientRect().height,
        borderTop: s.borderTopWidth,
        borderColor: s.borderTopColor,
      }
    })
    expect(metrics.height, `tab bar height at ${width}`).toBeGreaterThanOrEqual(56)
    expect(metrics.height, `tab bar height at ${width}`).toBeLessThanOrEqual(56 + 48)
    expect(metrics.borderTop).toBe('1px')
    const tabs = bar.locator('a.tab')
    const n = await tabs.count()
    expect(n).toBeGreaterThanOrEqual(5)
    for (let i = 0; i < n; i++) {
      expect(await tapHeight(page, tabs.nth(i)), `tab ${width} #${i}`).toBeGreaterThanOrEqual(44)
    }
    const badge = page.getByTestId('jobs-badge')
    await expect(badge).toBeVisible()
    const badgeFit = await badge.evaluate((el) => ({
      nowrap: getComputedStyle(el).whiteSpace,
      clipped: el.scrollWidth > el.clientWidth + 1,
    }))
    expect(badgeFit.nowrap).toBe('nowrap')
    expect(badgeFit.clipped, `Jobs badge clipped at ${width}`).toBe(false)
    const active = bar.locator('a.tab.on')
    await expect(active).toBeVisible()
    expect(await overflow(page), `tab bar ${width}`).toBeLessThanOrEqual(1)
  }
})

test('Phase 3: desktop sidebar is 224px with a ⌘K search trigger at 1280', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const side = page.getByRole('complementary', { name: 'Main menu' })
  await expect(side).toBeVisible()
  const box = await side.boundingBox()
  expect(box, 'sidebar on screen').toBeTruthy()
  expect(Math.round(box!.width)).toBe(224)
  const border = await side.evaluate((el) => getComputedStyle(el).borderRightWidth)
  expect(border).toBe('1px')
  const search = page.getByTestId('sidebar-search')
  await expect(search).toBeVisible()
  const finePointer = await page.evaluate(() => matchMedia('(hover: hover) and (pointer: fine)').matches)
  if (finePointer) await expect(search.getByText('⌘K')).toBeVisible()
  else await expect(search.getByText('⌘K')).toBeHidden()
  expect(await tapHeight(page, search)).toBeGreaterThanOrEqual(44)
  await search.click()
  await expect(page.getByTestId('command-palette')).toBeVisible()
  await page.keyboard.press('Escape')
  const on = side.locator('a.sb-item.on')
  await expect(on).toBeVisible()
  const rail = await on.evaluate((el) => getComputedStyle(el).boxShadow)
  expect(rail === 'none' ? '' : rail).toMatch(/inset|rgb/)
  expect(await overflow(page)).toBeLessThanOrEqual(1)
})

test('Phase 3: quotes, customers, and reports stay unclipped at 375, 768, and 1280', async ({ page }) => {
  test.setTimeout(120_000)
  await stubReports(page)
  for (const scheme of ['light', 'dark'] as const) {
    await seed(page, scheme)
    for (const width of [375, 768, 1280] as const) {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 800 })
      for (const path of ['/quotes', '/customers', '/reports'] as const) {
        await page.goto(path)
        await expect(page.locator('h1:visible').first()).toBeVisible()
        expect(await overflow(page), `${path} ${scheme} ${width}px`).toBeLessThanOrEqual(1)
        const wide = await page.evaluate(() => {
          const scrolling = document.scrollingElement ?? document.documentElement
          return scrolling.scrollWidth <= innerWidth
        })
        expect(wide, `${path} ${scheme} ${width}px scrollWidth`).toBe(true)
      }

      await page.goto('/quotes')
      const quoteRow = page.locator('.qline .list-row, .list-row').first()
      await expect(quoteRow).toBeVisible()
      expect(await tapHeight(page, quoteRow)).toBeGreaterThanOrEqual(44)
      const quoteTotal = page.locator('.q-total').first()
      if (await quoteTotal.count()) {
        const nums = await quoteTotal.evaluate((el) => getComputedStyle(el).fontVariantNumeric)
        expect(nums).toContain('tabular-nums')
      }

      await page.goto('/customers')
      const customerRow = page.locator('.cline .list-row, .list-row').first()
      await expect(customerRow).toBeVisible()
      expect(await tapHeight(page, customerRow)).toBeGreaterThanOrEqual(44)

      await page.goto('/reports')
      await expect(page.getByTestId('tech-scoreboard')).toBeVisible()
      await expect(page.getByTestId('tech-scoreboard').getByText('Alex Rivera With A Long Technician Name').filter({ visible: true })).toBeVisible()
      await expect(page.getByTestId('tech-scoreboard').getByText('45m').filter({ visible: true })).toBeVisible()
      const month = page.getByRole('combobox', { name: 'Month' })
      expect(await tapHeight(page, month)).toBeGreaterThanOrEqual(44)
      const how = page.locator('.how summary')
      expect(await tapHeight(page, how)).toBeGreaterThanOrEqual(44)
    }
  }
})

test('Phase 2 QA: job detail action icons stay at least 14px at 375×812', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/jobs/j-ui')
  const icons = page.getByTestId('job-field-actions').locator('svg, .iconify')
  await expect(icons.first()).toBeVisible()
  const n = await icons.count()
  expect(n).toBeGreaterThan(0)
  for (let i = 0; i < n; i++) {
    const box = await icons.nth(i).boundingBox()
    expect(box, `icon ${i} on screen`).toBeTruthy()
    expect(box!.width, `icon ${i} width`).toBeGreaterThanOrEqual(14)
    expect(box!.height, `icon ${i} height`).toBeGreaterThanOrEqual(14)
  }
})
