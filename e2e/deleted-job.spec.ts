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

test('QA restore path keeps the original customer after reload', async ({ page, team }) => {
  const name = `QA Restore ${rand()}`
  const email = `qa-restore-${rand()}@example.com`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('jane@email.com').fill(email)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!

  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('QA restore job')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('60')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: /Start job/ }).click()
  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!

  // A second live job is what used to recreate the customer after delete.
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('QA second job')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const secondJobId = page.url().split('/jobs/')[1]!

  await page.goto(`/jobs/${jobId}`)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Delete job/ }).click()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto(`/customers/${customerId}`)
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete customer' }).click()
  await expect.poll(async () => (await admin.from('customers').select('deleted').eq('org_id', team.orgId).eq('id', customerId).maybeSingle()).data?.deleted).toBe(true)
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('id, data, deleted').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((c) => c.data?.email === email).length
  }).toBe(0)

  await page.goto('/deleted')
  const jobRows = page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Job ·' })
  await expect(jobRows).toHaveCount(1)
  await jobRows.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Job restored' })).toBeVisible()
  await page.reload()
  await expect.poll(async () => (await admin.from('jobs').select('deleted, data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(false)
  const restored = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data
  expect(restored?.data?.customerId).toBe(customerId)
  const second = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', secondJobId).maybeSingle()).data
  expect(second?.data?.customerId).toBe(customerId)
  const live = ((await admin.from('customers').select('id, data, deleted').eq('org_id', team.orgId).eq('deleted', false)).data ?? [])
    .filter((c) => c.data?.email === email)
  expect(live).toHaveLength(1)
  expect(live[0]?.id).toBe(customerId)
  expect((await admin.from('invoices').select('deleted').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.deleted).toBe(false)
})

test('restoring a deleted invoice puts the link back on its job', async ({ page, team }) => {
  const name = `Invoice Restore ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Invoice link job')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('60')
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: /Start job/ }).click()
  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.id).toBe(invoiceId)

  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await page.getByRole('button', { name: 'Delete invoice' }).last().click()
  await expect.poll(async () => (await admin.from('invoices').select('deleted').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto('/deleted')
  const row = page.locator('.list-row').filter({ hasText: 'Invoice ·' }).filter({ hasText: name })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: /INV-.* restored/ })).toBeVisible()
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data?.invoiceId).toBe(invoiceId)

  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-linked-invoice')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create invoice', exact: true })).toHaveCount(0)
})

test('offline restore says to reconnect and does not stay on Restoring', async ({ page, team }) => {
  const name = `Offline Restore ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  const customerId = page.url().split('/customers/')[1]!
  await expect.poll(async () => (await admin.from('customers').select('id').eq('org_id', team.orgId).eq('id', customerId).maybeSingle()).data?.id).toBe(customerId)
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete customer' }).click()
  await expect.poll(async () => (await admin.from('customers').select('deleted').eq('org_id', team.orgId).eq('id', customerId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto('/deleted')
  const row = page.locator('.list-row').filter({ hasText: name })
  await expect(row).toBeVisible()
  await page.context().setOffline(true)
  await expect(page.locator('.page').getByText("You're offline. Reconnect, then restore again.")).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: "You're offline. Reconnect, then restore again." })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Restore' })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Restoring…' })).toHaveCount(0)
  await page.context().setOffline(false)
})
