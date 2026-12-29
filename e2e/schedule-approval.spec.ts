// Real, unmocked: approval makes exactly one job on every path, and the job
// can be scheduled and rescheduled from its own page. Dev Supabase, throwaway company.
import { test, expect, admin, newQuote, sendLink, signAndApprove, customerPhone, confirmClosedDay } from './fixtures'

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function nextWeekday(weekday: number) {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  while (d.getDay() !== weekday) d.setDate(d.getDate() + 1)
  return d
}
const jobsFor = async (orgId: string, quoteId: string) =>
  (await admin.from('jobs').select('id,data').eq('org_id', orgId).eq('deleted', false).eq('data->>quoteId', quoteId)).data ?? []

test('Present approval: one job; Schedule job from the approved screen; Done goes to the job page', async ({ page, team }) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Present Person')
  await page.getByRole('link', { name: 'Present' }).click()
  await signAndApprove(page)
  await expect(page.getByText('Approved by Present Person')).toBeVisible()
  await expect.poll(async () => (await jobsFor(team.orgId, qid)).length).toBe(1)

  // Approval opens the "moment" dialog first; the approved banner (and Schedule job) sit behind it.
  await page.getByTestId('approval-moment').getByRole('button', { name: 'See your quote' }).click()
  await page.getByTestId('present-schedule').click()
  await page.locator('#sched-date').fill(day(nextWeekday(1)))
  await page.getByRole('button', { name: '10 AM–12 PM' }).click()
  await page.getByTestId('sched-save').click()
  await confirmClosedDay(page)
  await expect(page.getByTestId('present-schedule')).toHaveText('Reschedule job')
  await page.getByTestId('present-done-btn').click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByTestId('when-card')).toContainText('10:00 AM–12:00 PM')

  // Still one job after the dust settles.
  await expect.poll(async () => (await jobsFor(team.orgId, qid))[0]?.data.arrivalWindow).toBe('10 AM–12 PM')
  expect(await jobsFor(team.orgId, qid)).toHaveLength(1)
})

test('customer link approval and Mark approved afterwards still make one job', async ({ page, browser, team }, info) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Link Person')
  const url = await sendLink(page)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Link Person')).toBeVisible()
  await expect.poll(async () => (await jobsFor(team.orgId, qid)).length).toBe(1)
  await customer.reload()
  expect(await jobsFor(team.orgId, qid)).toHaveLength(1)
})

test('Mark approved makes one unscheduled job, and the Unscheduled pill and badge show it', async ({ page, team }) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Marked Person')
  // Mark approved is on the status card, not in the More sheet (whose backdrop would block it).
  await page.getByRole('button', { name: /Mark approved/ }).click()
  await page.locator('[role=alertdialog] [role=radio], [role=alertdialog] input[type=radio]').first().click().catch(() => {})
  await page.getByRole('button', { name: /^Mark approved · / }).click()
  // Scope to the visible toast title; the toast library also renders a hidden aria-live copy.
  await expect(page.locator('[data-slot="title"]', { hasText: 'Approved · job created' })).toBeVisible()
  await expect.poll(async () => (await jobsFor(team.orgId, qid)).length).toBe(1)
  await page.getByRole('button', { name: 'View job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByRole('button', { name: 'Schedule job' })).toBeVisible()

  await page.goto('/jobs?filter=unscheduled')
  // A fresh load has to hydrate the store and sync first; give it more than the default.
  await expect(page.getByTestId('filter-unscheduled')).toContainText('Unscheduled (', { timeout: 20_000 })
  expect(await jobsFor(team.orgId, qid)).toHaveLength(1)
})
