// The iPhone date picker is the in-page calendar. A hidden native input used
// to open and close in the same tap (#221). WebKit runs this on the iPhone
// project (@iphone). Chromium runs the same touch flow (@date-touch) because
// the WebKit job is report-only.
import type { Locator, Page } from '@playwright/test'
import { test, expect, admin, holds, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

async function openJobCalendar(page: Page, how: 'field' | 'button') {
  await expect.poll(() => page.getByTestId('assignee-picker').getByRole('button').count()).toBeGreaterThan(0)
  const field = page.locator('#job-date')
  await field.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  if (how === 'field') await field.tap()
  else await page.getByRole('button', { name: 'Open calendar' }).tap()
  const cal = page.getByTestId('calendar')
  await expect(cal).toBeVisible()
  // The old bug closed the picker before the finger came up. It has to still
  // be open after the tap, not only for the instant Playwright checks.
  await holds(async () => cal.count(), 1, 400)
  await expect(page.getByRole('button', { name: 'Type the date' })).toBeVisible()
  return cal
}

async function pickOpenDay(cal: Locator, except: string[] = []) {
  const days = cal.locator('.cal-day:not(.out):not(.sun)')
  const count = await days.count()
  for (let i = 0; i < count; i++) {
    const day = days.nth(i)
    const iso = await day.getAttribute('data-date')
    if (!iso || except.includes(iso)) continue
    await day.scrollIntoViewIfNeeded()
    const box = (await day.boundingBox())!
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44)
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)
    await day.tap()
    return iso
  }
  throw new Error('no open weekday in the calendar')
}

test('mouse: the calendar button opens the in-page calendar and a day sticks', async ({ page }) => {
  await page.goto('/jobs/new')
  await expect(page.locator('input[type="date"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Open calendar' }).click()
  const cal = page.getByTestId('calendar')
  await expect(cal).toBeVisible()
  await expect(page.getByRole('button', { name: 'Type the date' })).toHaveCount(0)
  const day = cal.locator('.cal-day:not(.out)').nth(3)
  const iso = (await day.getAttribute('data-date'))!
  await day.click()
  await expect(cal).toHaveCount(0)
  await expect(page.locator('#job-date')).toHaveValue(iso)
})

test('iPhone: a finger can pick a date on create and change it on edit', { tag: ['@iphone', '@date-touch'] }, async ({ page, team }) => {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Date Pick ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('Date picker check')
  await expect(page.locator('input[type="date"]')).toHaveCount(0)

  const created = await pickOpenDay(await openJobCalendar(page, 'field'))
  await expect(page.locator('#job-date')).toHaveValue(created)
  await expect(page.getByTestId('calendar')).toHaveCount(0)

  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!.split(/[?#]/)[0]!
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.scheduledDate, { timeout: 20_000 }).toBe(created)

  await page.goto(`/jobs/${jobId}/edit`)
  await expect(page.locator('#job-date')).toHaveValue(created, { timeout: 15_000 })
  const edited = await pickOpenDay(await openJobCalendar(page, 'button'), [created])
  await expect(page.locator('#job-date')).toHaveValue(edited)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}$`))
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.scheduledDate, { timeout: 20_000 }).toBe(edited)
})
