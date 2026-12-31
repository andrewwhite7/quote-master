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

async function readyForOfflineReload(page: import('@playwright/test').Page) {
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  if (!(await page.evaluate(() => !!navigator.serviceWorker?.controller))) {
    await page.reload()
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
  }
}

test('offline restore on job and invoice rows is disabled, then the list reloads after reconnect', async ({ page, team }) => {
  test.setTimeout(90_000)
  const name = `Offline Restore ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Offline restore job')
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

  await page.goto(`/jobs/${jobId}`)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Delete job/ }).click()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto('/deleted')
  const jobRow = page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Job ·' })
  const invoiceRow = page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Invoice ·' })
  await expect(jobRow).toBeVisible()
  await expect(invoiceRow).toBeVisible()
  await readyForOfflineReload(page)
  await expect(page.getByRole('heading', { name: 'Recently deleted' })).toBeVisible()

  await page.context().setOffline(true)
  await page.evaluate(() => dispatchEvent(new Event('offline')))
  await expect(page.getByText("You're offline. Reconnect, then restore again.")).toBeVisible()
  await expect(jobRow.getByRole('button', { name: 'Restore' })).toBeDisabled()
  await expect(invoiceRow.getByRole('button', { name: 'Restore' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Restoring…' })).toHaveCount(0)
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Restore timed out. Try again.' })).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole('heading', { name: 'Recently deleted' })).toBeVisible()
  await expect(page.getByTestId('host-unreachable')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await expect(page.getByText("You're offline. Reconnect, then restore again.")).toBeVisible()
  await expect(page.getByText('Loading…')).toHaveCount(0, { timeout: 15_000 })
  const offlineJobRestore = page.locator('.list-row').filter({ hasText: 'Job ·' }).getByRole('button', { name: 'Restore' })
  const offlineInvoiceRestore = page.locator('.list-row').filter({ hasText: 'Invoice ·' }).getByRole('button', { name: 'Restore' })
  if (await offlineJobRestore.count()) await expect(offlineJobRestore).toBeDisabled()
  if (await offlineInvoiceRestore.count()) await expect(offlineInvoiceRestore).toBeDisabled()

  await page.context().setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await expect(page.getByText('Loading…')).toHaveCount(0, { timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await expect(page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Job ·' })).toBeVisible()
  await expect(page.locator('.list-row').filter({ hasText: name }).filter({ hasText: 'Invoice ·' })).toBeVisible()
  await expect(page.locator('.list-row').filter({ hasText: 'Job ·' }).getByRole('button', { name: 'Restore' })).toBeEnabled()
  await expect(page.locator('.list-row').filter({ hasText: 'Invoice ·' }).getByRole('button', { name: 'Restore' })).toBeEnabled()
})

test('restoring an invoice does not replace a different invoice already linked to the job', async ({ page, team }) => {
  const name = `Relink Guard ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const customerId = page.url().split('/customers/')[1]!
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Relink guard job')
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
  const firstInvoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', firstInvoiceId).maybeSingle()).data?.id).toBe(firstInvoiceId)

  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await page.getByRole('button', { name: 'Delete invoice' }).last().click()
  await expect.poll(async () => (await admin.from('invoices').select('deleted').eq('org_id', team.orgId).eq('id', firstInvoiceId).maybeSingle()).data?.deleted).toBe(true)

  await page.goto(`/jobs/${jobId}`)
  await page.getByRole('button', { name: 'Create invoice', exact: true }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const secondInvoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  expect(secondInvoiceId).not.toBe(firstInvoiceId)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data?.invoiceId).toBe(secondInvoiceId)

  await page.goto('/deleted')
  const row = page.locator('.list-row').filter({ hasText: 'Invoice ·' }).filter({ hasText: name })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: /already linked to a different invoice/ })).toBeVisible()
  await expect.poll(async () => (await admin.from('invoices').select('deleted').eq('org_id', team.orgId).eq('id', firstInvoiceId).maybeSingle()).data?.deleted).toBe(false)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data?.data?.invoiceId).toBe(secondInvoiceId)
})
