// Assign two techs to one job from the job form. Throwaway company only.
import { test, expect, admin, createUser, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

test('assigning two techs stores both and shows both names on the job', async ({ page, team }, info) => {
  const aName = `Tess Tech ${rand()}`
  const bName = `Blair Tech ${rand()}`
  const a = await createUser(team, 'tech', `multi-a-${info.workerIndex}`)
  const b = await createUser(team, 'tech', `multi-b-${info.workerIndex}`)
  await admin.from('members').update({ display_name: aName }).eq('org_id', team.orgId).eq('user_id', a.id)
  await admin.from('members').update({ display_name: bName }).eq('org_id', team.orgId).eq('user_id', b.id)

  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill('Two Tech Install')
  await page.getByPlaceholder(/Broken spring/).fill('Two-tech door install')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Install')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('400')
  await page.locator('#job-date').fill(day(new Date()))
  const picker = page.getByTestId('assignee-picker')
  await expect(picker.getByRole('button', { name: aName })).toBeVisible()
  await picker.getByRole('button', { name: aName }).click()
  await picker.getByRole('button', { name: bName }).click()
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await expect(page.getByText(new RegExp(`Assigned to\\s*(${aName}, ${bName}|${bName}, ${aName})`))).toBeVisible()

  await expect.poll(async () => {
    const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data
    return row?.data
  }).toMatchObject({
    assigneeId: a.id,
    assigneeIds: [a.id, b.id],
  })
})
