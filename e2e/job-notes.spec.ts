// Job notes are internal shop notes: add, view, edit, clear, reload, and keep
// them off the invoice. Related to #553.
import { test, expect, admin, createUser, signIn, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function createJob(page: import('@playwright/test').Page, name: string, notes: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Diagnostic visit')
  await page.getByTestId('job-form-notes').fill(notes)
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('89')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

test('job notes persist, edit, clear, and stay off the invoice', async ({ page, team }) => {
  const notes = `Gate code 4411 ${rand()}`
  const jobId = await createJob(page, `Notes ${rand()}`, notes)
  await expect(page.getByTestId('job-notes')).toHaveValue(notes)

  await page.reload()
  await expect(page.getByTestId('job-notes')).toHaveValue(notes)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.notes).toBe(notes)

  const edited = `${notes} · dog in yard`
  await page.getByTestId('job-notes').fill(edited)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.notes).toBe(edited)

  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  await expect(page.getByText(edited)).toHaveCount(0)
  await expect(page.getByText('Gate code 4411')).toHaveCount(0)

  await page.goto(`/jobs/${jobId}`)
  await page.getByTestId('job-notes-clear').click()
  await expect(page.getByTestId('job-notes')).toHaveValue('')
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.notes ?? '').toBe('')
})

test('empty notes stay empty, and a long note wraps on the job page', async ({ page }) => {
  const jobId = await createJob(page, `Empty notes ${rand()}`, '')
  await expect(page.getByTestId('job-notes')).toHaveValue('')
  await expect(page.getByTestId('job-notes-clear')).toHaveCount(0)

  const long = `Park on the street. ${'Call when close. '.repeat(40)}`.trim()
  await page.getByTestId('job-notes').fill(long)
  await expect(page.getByTestId('job-notes')).toHaveValue(long)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-notes')).toHaveValue(long)
})

test('offline note edits upload when signal returns', async ({ page, context, team }) => {
  const jobId = await createJob(page, `Offline notes ${rand()}`, 'Before offline')
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.notes).toBe('Before offline')

  await context.setOffline(true)
  await page.getByTestId('job-notes').fill('Typed in the driveway')
  await expect(page.getByTestId('job-notes')).toHaveValue('Typed in the driveway')
  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.notes, { timeout: 20_000 }).toBe('Typed in the driveway')
})

test('a tech can read and edit job notes and still cannot see the total', async ({ page, browser, team }, info) => {
  const notes = `Tech notes ${rand()}`
  const jobId = await createJob(page, `Tech notes ${rand()}`, notes)
  const tech = await createUser(team, 'tech', `tech-notes-w${info.workerIndex}`)
  await admin.from('members').update({ display_name: 'Tess Tech' }).eq('org_id', team.orgId).eq('user_id', tech.id)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data?.id ?? null).toBe(jobId)
  const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data
  await admin.from('jobs').update({ data: { ...row!.data, assigneeId: tech.id, assigneeName: 'Tess Tech' } }).eq('org_id', team.orgId).eq('id', jobId)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await tp.goto(`/jobs/${jobId}`)
  await expect(async () => { await tp.reload(); await expect(tp.getByTestId('job-notes')).toBeVisible({ timeout: 2000 }) }).toPass({ timeout: 20_000 })
  await expect(tp.getByTestId('job-notes')).toHaveValue(notes)
  await expect(tp.getByTestId('job-total')).toHaveCount(0)
  await expect(tp.getByTestId('job-parts-cost')).toHaveCount(0)
  await tp.getByTestId('job-notes').fill(`${notes} from tech`)
  await expect(tp.getByTestId('job-notes')).toHaveValue(`${notes} from tech`)
  await ctx.close()
})
