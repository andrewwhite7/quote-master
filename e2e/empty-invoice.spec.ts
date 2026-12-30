// An empty diagnostic job must not issue a $0 paid invoice. Related to #553.
import { test, expect, admin, confirmClosedDay } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function emptyJob(page: import('@playwright/test').Page, name: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Scheduled diagnostic')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

test('cannot invoice a job with no line items, and adding a line unblocks it', async ({ page, team }) => {
  const name = `Empty ${rand()}`
  const jobId = await emptyJob(page, name)
  await expect(page.getByTestId('job-needs-items')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Complete & invoice now' })).toBeDisabled()
  await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}`))
  await expect(page.getByTestId('job-status')).not.toHaveText('Paid')
  await expect.poll(async () => {
    const invoices = (await admin.from('invoices').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return invoices.filter((row) => row.data.jobId === jobId).length
  }).toBe(0)

  await page.getByRole('link', { name: 'Add line items' }).click()
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Diagnostic')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('79')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByTestId('job-needs-items')).toHaveCount(0)
  await page.getByRole('button', { name: 'Complete & invoice now' }).dblclick()
  await expect(page).toHaveURL(/\/invoices\//)
  await expect(page.getByTestId('invoice-status')).toHaveText('Unpaid')
  await expect.poll(async () => {
    const invoices = (await admin.from('invoices').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return invoices.filter((row) => row.data.jobId === jobId).length
  }).toBe(1)
})

test('an explicit $0 line can invoice as paid free or warranty work', async ({ page, team }) => {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(`Warranty ${rand()}`)
  await page.getByPlaceholder(/Broken spring/).fill('Warranty callback')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Warranty callback')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('0')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  await expect(page.getByTestId('invoice-total')).toHaveText('$0')
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data.status).toBe('paid')
})

test('a blocked empty-job invoice still syncs without a reload', async ({ page }) => {
  const name = `Sync stall ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await expect(page).toHaveURL(/\/customers\/.+/)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Scheduled diagnostic')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await expect(page.getByTestId('job-status')).toHaveText('Not scheduled')
  await expect(page.getByRole('button', { name: 'Complete & invoice now' })).toBeDisabled()
  await expect(page).toHaveURL(new RegExp(`/jobs/${jobId}`))
  await expect(page.getByTestId('job-needs-items')).toBeVisible()
  await page.goto(`/customers/${customerId}`)
  await expect(page.getByText('Not scheduled').first()).toBeVisible()
  await page.goto('/settings')
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 30_000 })
})

test('quick bill still refuses a blank or zero-price bill', async ({ page }) => {
  await page.goto('/invoices/quick-bill')
  await page.getByPlaceholder('Jane Smith').fill(`Quick ${rand()}`)
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
  await expect(page.getByText(/Every line item needs a name|at least one cent|Add a description or at least one line item/)).toBeVisible()
  await expect(page).toHaveURL(/quick-bill/)
})
