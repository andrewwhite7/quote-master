// Today command center (#136) on top of My Day (#148).
// Chromium runs this at iPad size, then the test resizes to phone, tablet, and desktop.
import type { Page } from '@playwright/test'
import { test, expect, admin, createUser, signIn, confirmClosedDay, newQuote } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function fits(page: Page) {
  const overflow = await page.evaluate(() => {
    const W = document.documentElement.clientWidth
    const doc = document.documentElement.scrollWidth - W
    const el = document.querySelector('.today-page')
    const box = el ? el.getBoundingClientRect().right - W : 999
    const off = [...document.querySelectorAll('.today-page *')].filter((node) => {
      const r = node.getBoundingClientRect()
      return r.width > 0 && r.right > W + 1
    }).length
    return Math.max(0, doc, box, off)
  })
  expect(overflow).toBeLessThanOrEqual(1)
}

async function tapTargets(page: Page) {
  const small = await page.locator('[data-testid="quick-actions"] a, [data-testid="attention-cards"] a, [data-testid="next-up"] .next-btn').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect()
      return { name: (e.textContent || '').trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) }
    }).filter((r) => r.w < 48 || r.h < 48))
  expect(small).toEqual([])
}

test('owner Today is a command center: hero, round actions, attention cards', async ({ page }) => {
  const name = `Wait Person ${rand()}`
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect(page.getByText('Sent', { exact: true }).first()).toBeVisible()

  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Loose Job ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('No date yet')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
  await expect(page.getByTestId('today-hero')).toContainText('Waiting on customer')
  await expect(page.getByTestId('today-hero-value')).toHaveText(/^\d+$/)
  const hero = Number(await page.getByTestId('today-hero-value').innerText())
  expect(hero).toBeGreaterThanOrEqual(1)
  await expect(page.getByTestId('attention-follow-up')).toContainText('Follow up')
  await expect(page.getByTestId('attention-schedule')).toContainText(/job(?:s need| needs) scheduling/)
  await expect(page.getByTestId('quick-quote')).toHaveAttribute('href', /\/quotes\?new=1/)
  await expect(page.getByTestId('quick-job')).toHaveAttribute('href', /\/jobs\/new/)
  await expect(page.getByTestId('quick-payment')).toBeVisible()
  await expect(page.getByTestId('quick-pricebook')).toHaveAttribute('href', /\/pricebook/)
  await expect(page.getByRole('group', { name: 'Which jobs' })).toBeVisible()

  for (const width of [375, 768, 820, 1024, 1180, 1280, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByTestId('today-hero-value')).toBeVisible()
    await fits(page)
    await tapTargets(page)
    const segBtns = page.getByRole('group', { name: 'Which jobs' }).getByRole('button')
    const boxes = await segBtns.evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect()
      return { top: Math.round(r.top), height: Math.round(r.height) }
    }))
    expect(boxes, `segments at ${width}`).toHaveLength(2)
    expect(boxes[0]!.top, `segment tops at ${width}`).toBe(boxes[1]!.top)
    expect(boxes[0]!.height, `segment heights at ${width}`).toBe(boxes[1]!.height)
    expect(boxes[0]!.height).toBeGreaterThanOrEqual(48)
    const jobsLink = await page.getByRole('link', { name: 'All jobs ›' }).boundingBox()
    const segBox = await page.getByRole('group', { name: 'Which jobs' }).boundingBox()
    expect(jobsLink!.y + jobsLink!.height).toBeLessThanOrEqual(segBox!.y + 1)
    if (width === 375) {
      const card = await page.getByTestId('attention-schedule').boundingBox()
      expect(card!.height).toBeLessThan(200)
    }
    if (width >= 1024) {
      await page.getByRole('button', { name: 'Hide sidebar' }).click()
      await fits(page)
      await tapTargets(page)
      await page.getByRole('button', { name: 'Show sidebar' }).click()
      await fits(page)
    }
  }
  await page.getByRole('button', { name: 'Mine', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Everyone', exact: true }).click()

  await page.setViewportSize({ width: 375, height: 900 })
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.goto('/')
  await expect(page.locator('html')).toHaveClass(/dark/)
  const ink = await page.getByTestId('today-hero-value').evaluate((el) => getComputedStyle(el).color)
  expect(ink).not.toBe('rgb(0, 0, 0)')
  await fits(page)
  await tapTargets(page)

  await page.getByTestId('attention-schedule').getByRole('link', { name: 'Schedule' }).click()
  await expect(page).toHaveURL(/\/jobs/)
})

test('an admin’s home stays Today in the title and the nav', async ({ browser, team }, info) => {
  const person = await createUser(team, 'admin', `today-admin-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const ap = await ctx.newPage()
  await signIn(ap, person.email)
  await ap.goto('/')
  await expect(ap.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
  await expect(ap.getByRole('heading', { name: 'My Day', exact: true })).toHaveCount(0)
  await expect(ap.getByRole('link', { name: 'Today', exact: true })).toBeVisible()
  await ap.setViewportSize({ width: 1280, height: 800 })
  await expect(ap.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name: 'Today', exact: true })).toBeVisible()
  await ctx.close()
})

test('tech My Day shows only that tech’s jobs, with Next up above the headline', async ({ page, browser, team }, info) => {
  const tech = await createUser(team, 'tech', `today-tech-${info.workerIndex}-${rand()}`)
  const other = await createUser(team, 'tech', `today-other-${info.workerIndex}-${rand()}`)
  const today = day(new Date())
  const own = `Own Day ${rand()}`
  const open = `Open Day ${rand()}`
  const theirs = `Other Day ${rand()}`
  const row = (id: string, name: string, assigneeId: string, window: string) => ({
    org_id: team.orgId,
    id,
    deleted: false,
    data: {
      id,
      status: 'scheduled',
      customer: { name, phone: '2145550100' },
      serviceAddress: '10 Oak St, Garland, TX',
      description: 'Visit',
      items: [{ id: 'line', name: 'Service call', qty: 1, price: 100 }],
      scheduledDate: today,
      arrivalWindow: window,
      assigneeId,
      assigneeName: '',
    },
  })
  const ownId = `own-${rand()}`
  const openId = `open-${rand()}`
  const otherId = `other-${rand()}`
  const { error } = await admin.from('jobs').insert([
    row(ownId, own, tech.id, '2–4 PM'),
    row(openId, open, '', '8–10 AM'),
    row(otherId, theirs, other.id, '10 AM–12 PM'),
  ])
  expect(error).toBeNull()

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await tp.goto('/')
  await expect(tp.getByRole('heading', { name: 'My Day', exact: true })).toBeVisible()
  await expect(tp.getByRole('heading', { name: 'Today', exact: true })).toHaveCount(0)
  await expect(tp.getByRole('link', { name: 'My Day', exact: true })).toBeVisible()
  await expect(tp.locator('.today-page')).toContainText(own, { timeout: 20_000 })
  await expect(tp.locator('.today-page')).not.toContainText(open)
  await expect(tp.locator('.today-page')).not.toContainText(theirs)
  const next = tp.getByTestId('next-up')
  await expect(next).toContainText(own)
  await expect(next).not.toContainText(open)
  await expect(next.getByRole('link', { name: 'Navigate' })).toHaveAttribute('href', /maps/)
  await expect(next.getByRole('link', { name: 'Call' })).toHaveAttribute('href', /^tel:/)
  await expect(tp.getByTestId('today-hero-value')).toHaveText('1')
  await expect(tp.getByTestId('quick-quote')).toBeVisible()
  await expect(tp.getByTestId('quick-job')).toBeVisible()
  await expect(tp.getByTestId('quick-payment')).toHaveCount(0)
  await expect(tp.getByTestId('quick-pricebook')).toHaveCount(0)
  await expect(tp.getByTestId('attention-cards')).toHaveCount(0)
  await expect(tp.getByRole('group', { name: 'Which jobs' })).toHaveCount(0)
  await tp.setViewportSize({ width: 1280, height: 800 })
  await expect(tp.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name: 'My Day', exact: true })).toBeVisible()
  await expect(tp.getByRole('heading', { name: 'My Day', exact: true })).toBeVisible()
  await tp.setViewportSize({ width: 375, height: 667 })
  const nextBox = (await next.boundingBox())!
  const heroBox = (await tp.getByTestId('today-hero').boundingBox())!
  expect(nextBox.y).toBeLessThan(heroBox.y)
  expect(nextBox.y + nextBox.height).toBeLessThanOrEqual(667)
  await fits(tp)
  await tapTargets(tp)
  await ctx.close()

  // The signed-in owner still sees the other tech's job, under that job's own name.
  // Next up is the earlier unassigned stop, so the other tech's job is a schedule row.
  await page.goto('/')
  const otherRow = page.getByTestId('todays-jobs').locator(`a[href="/jobs/${otherId}"]`)
  await expect(otherRow).toContainText(theirs, { timeout: 20_000 })
  await expect(otherRow).toContainText('10:00 AM')
  await expect(page.getByTestId('todays-jobs')).toContainText(own)
  await expect(page.getByTestId('next-up')).toContainText(open)
  await expect(page.getByTestId('next-up')).toContainText('8:00 AM–10:00 AM')
})
