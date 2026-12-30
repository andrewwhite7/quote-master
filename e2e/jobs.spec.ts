// Happy path: approved quote becomes a job, then an invoice, then a recorded payment.
// Emails are written to e2e/.outbox (nothing is really sent).
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, admin, createUser, newQuote, dbQuote, signAndApprove, signIn, confirmClosedDay } from './fixtures'
import { expectCreateDateInputKeepsFormNodes } from './jobDateDom'

interface Mail { to: string[], subject: string, text: string, html: string }
const OUTBOX = 'e2e/.outbox'
const mailTo = (addr: string): Mail[] => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr))
  : []
const rand = () => Math.random().toString(36).slice(2, 8)

/** YYYY-MM-DD, local time, `days` from today. */
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function nextWeekday(weekday: number) {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  while (d.getDay() !== weekday) d.setDate(d.getDate() + 1)
  return d
}
const money = (s: string) => Number(s.replace(/[^\d.-]/g, ''))

async function paidThisMonth(page: Page) {
  await page.goto('/')
  return money(await page.getByTestId('paid-this-month').innerText())
}

const dbRow = async (table: 'jobs' | 'invoices', orgId: string, id: string) =>
  (await admin.from(table).select('*').eq('org_id', orgId).eq('id', id).maybeSingle()).data

async function pay(page: Page, method: string, amount?: number) {
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: method }).click()
  if (amount != null) await page.getByRole('spinbutton', { name: 'Amount' }).fill(String(amount))
  await page.getByRole('button', { name: /^Record \$/ }).click()
}

async function directJob(page: Page, name: string, price: number) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Diagnostic visit')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill(String(price))
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

test('create job: the date input does not add or remove a node in the form', async ({ page }) => {
  await expectCreateDateInputKeepsFormNodes(page)
})

test('approved quote → job → assigned → Sunday warning → complete → invoice → paid; revenue goes up', async ({ page, team }, info) => {
  // Someone on the team to assign it to (any member can be assigned).
  const techName = `Tess Tech ${rand()}`
  const tech = await createUser(team, 'tech', `tech-w${info.workerIndex}`)
  await admin.from('members').update({ display_name: techName }).eq('org_id', team.orgId).eq('user_id', tech.id)

  const before = await paidThisMonth(page)

  // 1. An approved quote.
  const cust = `cust-${rand()}@example.com`
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Job Person')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  await page.getByPlaceholder('123 Main St, Garland').fill('12 Oak Ln, Garland')
  await page.getByRole('link', { name: 'Present' }).click()
  await signAndApprove(page)
  await expect(page.getByText('Approved by Job Person')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.data.approval?.total).toBeTruthy()
  const approvedTotal = (await dbQuote(team.orgId, qid))!.data.approval.total as number

  // 2. Approval created one unscheduled, unassigned job with the approved work.
  await page.goto('/')
  await expect(page.getByText(/job(?:s need| needs).*scheduling/)).toBeVisible()
  await page.goto(`/q/${qid}`)
  // The banner tells the truth about a job with no date yet.
  await expect(page.getByRole('link', { name: 'View job · Not scheduled' })).toBeVisible()
  await page.getByRole('link', { name: /View job/ }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await expect(page.getByTestId('job-status')).toHaveText('Not scheduled')
  await expect(page.getByText(/Assigned to\s*Unassigned/)).toBeVisible()
  expect(money(await page.getByTestId('job-total').innerText())).toBe(approvedTotal)
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.scheduledDate).toBe('')

  // 3. Schedule and assign the job from Edit.
  await page.getByRole('link', { name: 'Edit' }).click()
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Job Person')
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue('12 Oak Ln, Garland')
  expect(money(await page.locator('.job-total').innerText())).toBe(approvedTotal)
  const who = page.getByTestId('assignee-picker')
  await expect(who.getByRole('button', { name: techName })).toBeVisible()
  await who.getByRole('button', { name: techName }).click()

  // 4. Sunday: warned right away, and again before saving.
  const date = page.locator('#job-date')
  await date.fill(day(nextWeekday(0)))
  await expect(page.getByRole('alert').filter({ hasText: 'closed on Sundays' })).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const sundayDialog = page.getByRole('alertdialog')
  await expect(sundayDialog).toBeVisible()
  await expect(sundayDialog).toContainText('is a Sunday. Schedule this job on a Sunday anyway?')
  await page.getByRole('button', { name: 'Pick another day' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  const monday = day(nextWeekday(1))
  await date.fill(monday)
  await page.getByRole('button', { name: '8–10 AM' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(`/jobs/${jobId}`)

  // Booking confirmation is explicit after an auto-created job is scheduled.
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: 'Send confirmation email' }).click()
  await expect.poll(() => mailTo(cust).filter((m) => m.subject.startsWith('You\'re booked')).length, { timeout: 15_000 }).toBe(1)
  const mail = mailTo(cust).find((m) => m.subject.startsWith('You\'re booked'))!
  const longMonday = new Date(`${monday}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  expect(mail.text).toContain(`Date: ${longMonday}`)
  expect(mail.text).toContain('Arrival window: 8–10 AM')
  expect(mail.text).toContain(`Technician: ${techName}`)
  expect(mail.text).toContain('Address: 12 Oak Ln, Garland')

  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.assigneeId).toBe(tech.id)
  const dbJob = (await dbRow('jobs', team.orgId, jobId))!
  expect(dbJob.data).toMatchObject({ quoteId: qid, scheduledDate: monday, status: 'scheduled', assigneeName: techName })

  // 5. Start → Complete & invoice.
  await expect(page.getByTestId('job-status')).toHaveText('Scheduled')
  await page.getByRole('button', { name: /Start job/ }).click()
  await expect(page.getByTestId('job-status')).toHaveText('In progress')
  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invId = page.url().split('/invoices/')[1]!.split('?')[0]!
  await expect(page.getByTestId('invoice-status')).toHaveText('Unpaid')
  expect(money(await page.getByTestId('invoice-total').innerText())).toBe(approvedTotal) // invoice total = quote total

  // 6. Invalid attempts update immediately; a valid correction clears stale errors.
  await page.getByRole('button', { name: /Record payment/ }).click()
  await page.getByRole('radio', { name: 'Cash' }).click()
  const amountField = page.getByRole('spinbutton', { name: 'Amount' })
  const record = page.getByRole('button', { name: /^Record \$/ })
  await amountField.fill(String(approvedTotal + 1))
  await expect(page.getByRole('alert')).toContainText('more than the')
  await expect(record).toBeDisabled()
  await amountField.fill('')
  await expect(page.getByRole('alert')).toContainText('Enter the amount paid')
  await expect(record).toBeDisabled()
  await amountField.fill(String(approvedTotal))
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(record).toBeEnabled()
  await record.click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  await expect(page.locator('.paid-banner')).toContainText('by Cash')

  // 7. Job shows Paid; database agrees; the money stat moved by exactly the invoice.
  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-status')).toHaveText('Paid')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.data.status).toBe('paid')
  const dbInv = (await dbRow('invoices', team.orgId, invId))!
  expect(dbInv.number).toBeGreaterThanOrEqual(1001)
  expect(dbInv.data).toMatchObject({ total: approvedTotal, jobId, payment: { method: 'cash', amount: approvedTotal } })
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.status).toBe('paid')
  expect(await paidThisMonth(page)).toBe(before + approvedTotal)

  // The quote now opens its job instead of offering a second one.
  await page.goto(`/q/${qid}`)
  await expect(page.getByRole('link', { name: /View job · Paid/ })).toBeVisible()
})

test('a device with an old copy can’t erase a recorded payment', async ({ page, team }) => {
  await directJob(page, `Stale ${rand()}`, 120)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invId = page.url().split('/invoices/')[1]!
  await pay(page, 'Check')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.data.status).toBe('paid')
  // Another device uploads its unpaid copy over it.
  const row = (await dbRow('invoices', team.orgId, invId))!
  const { payment: _p, ...unpaid } = row.data
  await admin.from('invoices').update({ data: { ...unpaid, status: 'unpaid' } }).eq('org_id', team.orgId).eq('id', invId)
  const after = (await dbRow('invoices', team.orgId, invId))!
  expect(after.data).toMatchObject({ status: 'paid', payment: { method: 'check', amount: 120 } })
})

test('techs don’t see delete for jobs or invoices', async ({ page, browser, team }, info) => {
  const jobId = await directJob(page, `Tech View ${rand()}`, 40)
  const tech = await createUser(team, 'tech', `tech2-w${info.workerIndex}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await tp.goto(`/jobs/${jobId}`)
  await expect(async () => { await tp.reload(); await expect(tp.getByTestId('job-status')).toBeVisible({ timeout: 2000 }) }).toPass({ timeout: 20_000 })
  await tp.getByRole('button', { name: 'More' }).click()
  await expect(tp.getByRole('button', { name: /Delete job/ })).toHaveCount(0)
  await ctx.close()
})

test('Quick bill creates one completed job and its normal unpaid invoice', async ({ page, team }) => {
  const name = `Quick bill ${rand()}`
  await page.goto('/invoices')
  await expect(page.getByText(/Quick bill is for work you.ve already done/)).toBeVisible()
  await page.locator('.row').getByRole('link', { name: 'Quick bill' }).click()
  await expect(page.getByRole('heading', { name: 'Work completed' })).toBeVisible()
  await expect(page.getByText(/Bill for work you.ve already done/)).toBeVisible()
  const create = page.getByRole('button', { name: 'Create invoice', exact: true })
  await create.click()
  const customer = page.getByPlaceholder('Jane Smith')
  await expect(customer).toHaveAttribute('aria-invalid', 'true')
  await expect(customer).toBeFocused()
  await customer.fill(name)
  const completion = page.getByLabel('Work completed')
  await completion.fill('2099-12-31')
  await create.click()
  await expect(page.locator('#work-completed-range')).toBeVisible()
  await completion.fill('2025-02-30')
  await completion.blur()
  await expect(page.locator('#work-completed-range')).toHaveCount(0)
  await expect(page.locator('#work-completed-err')).toHaveText(/Enter a date/)
  // 2025-11-09 is a Sunday. The closed-day warning has to show for the completion date.
  await page.getByLabel('Work completed').fill('2025-11-09')
  await expect(page.getByRole('alert').filter({ hasText: 'closed on Sundays' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Item name' }).fill('Repair')
  await create.click()
  await expect(page.getByText(/at least one cent/)).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Price' })).toHaveAttribute('aria-invalid', 'true')
  await page.getByRole('spinbutton', { name: 'Quantity' }).fill('2')
  await page.getByRole('spinbutton', { name: 'Price' }).fill('99.99')
  await create.click()
  const anyway = page.getByRole('alertdialog').getByRole('button', { name: 'Create invoice anyway' })
  await anyway.evaluate(button => { button.click(); button.click() })
  await expect(page).toHaveURL(/\/invoices\/(?!quick-bill)[^/?]+$/)
  await expect(page.getByRole('button', { name: 'Record payment' })).toBeVisible()
  await expect(page.locator('.list-row', { hasText: 'Repair' })).toHaveCount(1)
  await expect(page.getByTestId('invoice-timeline').locator('time')).toHaveText(/^Nov 9(, 2025)?$/)
  await expect(page.locator('.head')).toContainText('Nov 9, 2025')
  const id = page.url().split('/invoices/')[1]!
  await expect.poll(async () => (await dbRow('invoices', team.orgId, id))?.data.total).toBe(199.98)
  const invoice = (await dbRow('invoices', team.orgId, id)).data
  expect(invoice.status).toBe('unpaid')
  expect(invoice.customerId).toBeTruthy()
  expect(invoice.createdAt).toContain('2025-11-09')
  expect(invoice.description ?? '').not.toContain('Repair')
  const job = (await dbRow('jobs', team.orgId, invoice.jobId)).data
  expect(job).toMatchObject({ source: 'quick-bill', status: 'invoiced', invoiceId: id, customerId: invoice.customerId })
  expect(job.completedAt).toContain('2025-11-09')
  for (const table of ['jobs', 'invoices']) {
    const { data } = await admin.from(table).select('id').eq('org_id', team.orgId).eq('data->customer->>name', name)
    expect(data).toHaveLength(1)
  }
})
