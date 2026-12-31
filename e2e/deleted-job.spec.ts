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
  const row = page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Job ·' })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Job restored' })).toBeVisible()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(false)
})

test('restoring a job also restores its deleted customer and does not create a duplicate', async ({ page, team }) => {
  const name = `Restore Customer ${rand()}`
  const email = `restore-${rand()}@example.com`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('jane@email.com').fill(email)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Restore with customer')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!

  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Delete job/ }).click()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto(`/customers/${customerId}`)
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete customer' }).click()
  await expect(page).toHaveURL(/\/customers\/?$/)
  await expect.poll(async () => (await admin.from('customers').select('deleted').eq('org_id', team.orgId).eq('id', customerId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto('/deleted')
  const row = page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Job ·' })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Job restored' })).toBeVisible()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(false)
  await expect.poll(async () => (await admin.from('customers').select('deleted').eq('org_id', team.orgId).eq('id', customerId).maybeSingle()).data?.deleted).toBe(false)
  const matches = ((await admin.from('customers').select('id, data, deleted').eq('org_id', team.orgId).eq('deleted', false)).data ?? [])
    .filter((c) => c.data?.email === email)
  expect(matches).toHaveLength(1)
  expect(matches[0]?.id).toBe(customerId)
})
