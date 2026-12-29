// A quote can be approved with no customer, which used to create a job that
// could be completed and invoiced as "No name". Completing now asks for a
// customer, and attaching one later updates the invoice and warranty.
import { test, expect, admin, newQuote, dbQuote } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

test('cannot invoice a nameless job, and attaching a customer updates the invoice and warranty', async ({ page, team }) => {
  const qid = await newQuote(page)
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.status).toBe('sent')
  await page.getByRole('button', { name: 'Mark approved', exact: true }).click()
  const sheet = page.getByRole('alertdialog', { name: /Mark quote #\d+ approved/ })
  if (await sheet.getByRole('radio').count()) await sheet.getByRole('radio').first().click()
  await sheet.getByRole('button', { name: /Mark approved/ }).click()
  await expect(page.getByRole('link', { name: /View job/ })).toBeVisible()
  await page.getByRole('link', { name: /View job/ }).click()

  await expect(page.getByTestId('job-needs-customer')).toBeVisible()
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page.getByTestId('job-needs-customer')).toBeVisible()
  await expect(page).toHaveURL(/\/jobs\//)

  const name = `Pat Customer ${rand()}`
  await page.getByRole('link', { name: 'Add customer' }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('jane@email.com').fill(`pat-${rand()}@example.com`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByTestId('job-needs-customer')).toHaveCount(0)

  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  await expect(page.getByText(name)).toBeVisible()

  let jobId = ''
  await expect.poll(async () => {
    const jobs = (await admin.from('jobs').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    jobId = jobs.find((j) => j.data.quoteId === qid)?.id ?? ''
    return jobId
  }).not.toBe('')
  await expect.poll(async () => {
    const inv = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('deleted', false)).data!
      .find((i) => i.data.jobId === jobId)
    return inv?.data.customer?.name
  }).toBe(name)

  await page.goto(`/jobs/${jobId}/edit`)
  const corrected = `Riley Customer ${rand()}`
  await page.getByPlaceholder('Jane Smith').fill(corrected)
  await page.getByPlaceholder('jane@email.com').fill(`riley-${rand()}@example.com`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  await expect.poll(async () => {
    const inv = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('deleted', false)).data!
      .find((i) => i.data.jobId === jobId)
    return inv?.data.customer?.name
  }).toBe(corrected)
  await expect.poll(async () => {
    const rec = (await admin.from('warranties').select('data').eq('org_id', team.orgId).eq('id', `w_${jobId}`).maybeSingle()).data
    return rec?.data.customer?.name
  }).toBe(corrected)

  await page.goto('/invoices')
  await expect(page.getByText(corrected)).toBeVisible()
  await page.goto('/warranties')
  await expect(page.getByText(corrected)).toBeVisible()
})
