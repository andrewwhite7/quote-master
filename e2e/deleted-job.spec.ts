// A deleted job is soft-deleted and must show in Recently deleted (#593).
import { test, expect, admin, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

test('a deleted job appears in Recently deleted and can be restored', async ({ page, team }) => {
  const name = `Deleted Job ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('QA cleanup job')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!

  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await expect(page.getByRole('alertdialog')).toContainText('Recently deleted')
  await page.getByRole('alertdialog').getByRole('button', { name: /Delete job/ }).click()
  await expect(page).toHaveURL(/\/jobs/)
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto('/deleted')
  await expect(page.getByRole('heading', { name: 'Recently deleted' })).toBeVisible()
  const row = page.locator('.list-row').filter({ hasText: name })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Job restored' })).toBeVisible()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(false)
})
