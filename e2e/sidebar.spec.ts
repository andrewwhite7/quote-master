// Desktop sidebar: collapse, remember it on this device, expand again.
// The money bar sits beside the sidebar, so it has to follow the same width.
import { test, expect, confirmClosedDay } from './fixtures'

test('sidebar collapses, stays collapsed after reload, and the money bar follows', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  const hide = page.getByRole('button', { name: 'Hide sidebar' })
  const show = page.getByRole('button', { name: 'Show sidebar' })
  const side = page.getByRole('complementary', { name: 'Main menu' })
  await expect(hide).toHaveAttribute('aria-expanded', 'true')
  await expect(side).toBeVisible()
  const margin = () => page.evaluate(() => getComputedStyle(document.querySelector('.main')!).marginLeft)
  const openWidth = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--sidebar-open-w').trim())
  await expect.poll(margin).toBe(await openWidth())
  const openTitle = (await page.locator('h1').first().boundingBox())!

  await hide.click()
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect(show).toBeFocused()
  await expect(side).toBeHidden()
  await expect.poll(margin).toBe('0px')
  // The banner is in normal flow, so collapsed padding must not grow with
  // --update-h. A real banner and the fixed button move together.
  const slack = () => page.evaluate(() => {
    const pageTop = document.querySelector('.main .page')!.getBoundingClientRect().top
    const toggle = document.querySelector('.sb-toggle')!.getBoundingClientRect().bottom
    const pad = parseFloat(getComputedStyle(document.querySelector('.main')!).paddingTop)
    return { gap: Math.round(pageTop - toggle), pad }
  })
  const plain = await slack()
  expect(plain.pad).toBe(0)
  await page.evaluate(() => {
    const b = document.createElement('div')
    b.id = 'e2e-banner'
    b.style.cssText = 'height:48px'
    document.querySelector('.shell')!.before(b)
    document.documentElement.style.setProperty('--update-h', '48px')
  })
  const withBanner = await slack()
  expect(withBanner.pad).toBe(0)
  expect(Math.abs(withBanner.gap - plain.gap)).toBeLessThanOrEqual(1)
  await page.evaluate(() => {
    document.getElementById('e2e-banner')?.remove()
    document.documentElement.style.removeProperty('--update-h')
  })
  const closedTitle = (await page.locator('h1').first().boundingBox())!
  // The page is centered, and collapsed pages keep a 64px inset for the button,
  // so the title moves left by less than the full sidebar width.
  expect(closedTitle.x).toBeLessThan(openTitle.x - 48)
  expect(await page.evaluate(() => localStorage.getItem('sf-sidebar'))).toBe('collapsed')

  await page.reload()
  await expect(page.locator('h1').first()).toBeVisible()
  await expect(show).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(margin).toBe('0px')

  await show.click()
  await expect(hide).toHaveAttribute('aria-expanded', 'true')
  await expect(side).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('sf-sidebar'))).toBe('open')
  await expect.poll(margin).toBe(await openWidth())
  // The toggle sits before the menu, so Tab walks into the sidebar when it is open
  // and skips those links when it is collapsed.
  await page.keyboard.press('Tab')
  await expect(side.getByTestId('sidebar-search')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(side.getByRole('link', { name: 'Today', exact: true })).toBeFocused()
  await hide.click()
  await expect(show).toBeFocused()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => document.activeElement?.closest('.sb-nav, .sb-foot') != null)).toBe(false)

  await page.setViewportSize({ width: 1024, height: 800 })
  for (const path of ['/', '/quotes']) {
    await page.goto(path)
    await expect(page.locator('.main h1').first()).toBeVisible()
    const hit = await page.evaluate(() => {
      const btn = document.querySelector('.sb-toggle')!.getBoundingClientRect()
      const overlaps = (r: DOMRect) => r.width > 0 && r.height > 0
        && btn.left < r.right - 1 && btn.right > r.left + 1 && btn.top < r.bottom - 1 && btn.bottom > r.top + 1
      const heading = document.querySelector('.main h1')!.getBoundingClientRect()
      const first = document.querySelector('.main .page h1, .main .page p')!.getBoundingClientRect()
      return { heading: overlaps(heading), first: overlaps(first), pad: getComputedStyle(document.querySelector('.main .page')!).paddingLeft }
    })
    expect(hit.pad).toBe('64px')
    expect(hit.heading).toBe(false)
    expect(hit.first).toBe(false)
  }
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await show.click()
  await expect.poll(async () => page.evaluate(() => getComputedStyle(document.querySelector('.main .page')!).paddingLeft)).toBe('16px')

  // Phones keep the tab bar. The saved choice must not collapse that layout.
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeVisible()
  await expect(page.getByRole('button', { name: /sidebar/ })).toHaveCount(0)
  await expect.poll(async () => page.evaluate(() => getComputedStyle(document.querySelector('.main .page')!).paddingLeft)).toBe('16px')

  await page.setViewportSize({ width: 1180, height: 820 })
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Sidebar Bar')
  await page.getByPlaceholder(/Broken spring/).fill('Invoice this')
  // A $0 invoice is Paid and has no Payment bar. Give this job a real total.
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('240')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await page.getByRole('button', { name: 'Start job' }).click()
  await page.getByRole('button', { name: 'Complete & invoice' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const bar = page.getByRole('region', { name: 'Payment' })
  await expect(bar).toBeVisible()
  const openBar = (await bar.boundingBox())!
  expect(openBar.x).toBeGreaterThanOrEqual(parseFloat(await openWidth()) - 2)

  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await expect.poll(async () => Math.round((await bar.boundingBox())!.x)).toBe(0)
  const closedBar = (await bar.boundingBox())!
  expect(closedBar.width).toBeGreaterThan(openBar.width)

  await page.setViewportSize({ width: 768, height: 900 })
  const tabletBar = (await bar.boundingBox())!
  expect(tabletBar.x).toBeLessThan(8)
})

// Issue #97: customer and equipment detail keep the desktop sidebar, and
// the phone layout has no sidebar. The customer is made in the app (QA Sandbox only).
test('customer detail shows the sidebar at 1280 and not at 375', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await expect(page).toHaveURL(/\/customers\/.+/)
  await expect(page.getByRole('complementary', { name: 'Main menu' })).toBeVisible()
  await page.setViewportSize({ width: 375, height: 800 })
  await expect(page.getByRole('complementary', { name: 'Main menu' })).toBeHidden()
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeHidden()
})
