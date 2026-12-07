// Jobs v1: approved quote → job → invoice → payment, and the money stats.
// Emails are written to e2e/.outbox (nothing is really sent).
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, admin, createUser, newQuote, dbQuote, signAndApprove, signIn, confirmClosedDay } from './fixtures'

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
/** What "Paid this month" should show: every paid, non-deleted invoice of the team paid this month. */
async function dbPaidThisMonth(orgId: string) {
  const { data } = await admin.from('invoices').select('data, deleted').eq('org_id', orgId).eq('deleted', false)
  const now = new Date()
  return Math.round((data ?? []).reduce((t, r) => {
    const p = r.data.payment
    if (r.data.status !== 'paid' || !p) return t
    const d = new Date(p.at)
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() ? t + p.amount : t
  }, 0) * 100) / 100
}
const dbRow = async (table: 'jobs' | 'invoices', orgId: string, id: string) =>
  (await admin.from(table).select('*').eq('org_id', orgId).eq('id', id).maybeSingle()).data

async function pay(page: Page, method: string, amount?: number) {
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: method }).click()
  if (amount != null) await page.getByRole('spinbutton', { name: 'Amount' }).fill(String(amount))
  await page.getByRole('button', { name: /^Record \$/ }).click()
}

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
  const who = page.getByLabel('Assigned to')
  await expect(who.locator('option', { hasText: techName })).toHaveCount(1)
  await who.selectOption({ label: techName })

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

/** Service call with no quote: one custom line, scheduled today. Returns the job id. */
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

test('invoice list shows balances, filters and opens an invoice', async ({ page }) => {
  test.setTimeout(90_000)
  const name = `Invoice List ${rand()}`
  await directJob(page, name, 245.5)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  const invoiceNumber = await page.locator('header h1').innerText()
  const invoiceDate = await page.locator('.head .row .muted').innerText()

  await page.goto('/invoices')
  const row = page.getByRole('link', { name: new RegExp(name) })
  await expect(row).toContainText(invoiceNumber.replace('Invoice ', ''))
  await expect(row).toContainText(invoiceDate)
  await expect(row).toContainText('$245.5')
  await expect(row).toContainText('Balance due $245.5')
  await expect(row).toContainText('Unpaid')
  const filters = page.getByRole('group', { name: 'Show' })
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 900 })
    for (const label of ['All', 'Unpaid', 'Paid']) {
      await expect(filters.getByRole('button', { name: label, exact: true })).toBeVisible()
    }
    await filters.getByRole('button', { name: 'Paid', exact: true }).click()
    await expect(filters.getByRole('button', { name: 'Paid', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(row).toHaveCount(0)
    await filters.getByRole('button', { name: 'Unpaid', exact: true }).click()
    await expect(filters.getByRole('button', { name: 'Unpaid', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(row).toBeVisible()
  }
  await row.click()
  await expect(page).toHaveURL(`/invoices/${invoiceId}`)
  await pay(page, 'Cash', 45.5)
  await page.goto('/invoices')
  await expect(row).toContainText('Part paid')
  await expect(row).toContainText('Balance due $200')
  await page.getByRole('button', { name: 'Unpaid', exact: true }).click()
  await expect(row).toBeVisible()
  await row.click()
  await pay(page, 'Cash')
  await page.goto('/invoices')
  await page.getByRole('button', { name: 'Paid', exact: true }).click()
  await expect(row).toContainText('Balance due $0')
  await expect(row).toContainText('Paid')
  await page.getByPlaceholder('Search customer or invoice #').fill(name)
  await expect(row).toBeVisible()

  await page.setViewportSize({ width: 375, height: 900 })
  await page.getByRole('navigation', { name: 'Tabs' }).getByRole('link', { name: 'More' }).click()
  await page.getByRole('link', { name: /Invoices/ }).click()
  await expect(row).toBeVisible()
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark' }).click()
  await page.goto('/invoices')
  await expect(page.locator('html')).toHaveClass(/dark/)
  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    if (width >= 1024) await expect(page.locator('aside[aria-label="Main menu"]').getByRole('link', { name: 'Invoices' })).toBeVisible()
  }
})

test('two payments in one month add up; invoice numbers go in order; history and Today show them', async ({ page, team }) => {
  const before = await paidThisMonth(page)
  const nameA = `Walk In ${rand()}`
  const nameB = `Walk In ${rand()}`

  const a = await directJob(page, nameA, 89)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invA = page.url().split('/invoices/')[1]!
  await pay(page, 'Zelle')
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  expect(await paidThisMonth(page)).toBe(before + 89)

  await directJob(page, nameB, 245.5)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invB = page.url().split('/invoices/')[1]!
  await pay(page, 'Card')
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  // The second payment moves the stat too (the Round 3 bug was the opposite).
  expect(await paidThisMonth(page)).toBe(before + 89 + 245.5)

  // Server-assigned invoice numbers, in order.
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invB))?.number).toBeTruthy()
  const [na, nb] = [(await dbRow('invoices', team.orgId, invA))!.number, (await dbRow('invoices', team.orgId, invB))!.number]
  expect(nb).toBe(na + 1)

  // Today's jobs at the top of home.
  await page.goto('/')
  const today = page.getByTestId('todays-jobs')
  await expect(today.getByText(nameA)).toBeVisible()
  await expect(today.getByText(nameB)).toBeVisible()

  // Customer history: their job and invoice alongside quotes.
  await expect.poll(async () => (await dbRow('jobs', team.orgId, a))?.data.customerId).toBeTruthy()
  const custId = (await dbRow('jobs', team.orgId, a))!.data.customerId as string
  await page.goto(`/customers/${custId}`)
  await expect(page.locator('.section-title', { hasText: 'Jobs' })).toContainText('1')
  await expect(page.getByRole('link', { name: /Diagnostic visit/ })).toBeVisible()
  await expect(page.getByRole('link', { name: `INV-${na}` })).toBeVisible()
  await expect(page.getByText('$89 paid')).toBeVisible()
})

test('Jobs tab groups by day with Today first', async ({ page }) => {
  const name = `Grouped ${rand()}`
  await directJob(page, name, 50)
  await page.goto('/')
  await page.locator('nav.tabbar').getByRole('link', { name: 'Jobs' }).click()
  await expect(page).toHaveURL('/jobs')
  const first = page.locator('section.day').first()
  await expect(first.locator('.section-title')).toContainText('Today')
  await expect(first.getByText(name)).toBeVisible()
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

// ---------------------------------------------------------------- QA round (Dec 2)

test('quote marked Approved by hand (no signature) makes its job with the items and total', async ({ page, team }) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Phone Yes')
  await page.getByRole('button', { name: 'Mark approved', exact: true }).click()
  // Several options and no signature: asks which one while approving.
  await page.getByRole('radio', { name: /High-Cycle/ }).click()
  await page.getByRole('button', { name: 'Mark approved · $1,149' }).click()
  await page.getByRole('link', { name: /View job/ }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await expect(page.getByTestId('job-status')).toHaveText('Not scheduled')
  await expect(page.getByTestId('job-total')).toHaveText('$1,149')
  await expect(page.getByRole('link', { name: /Quote #/ })).toBeVisible() // linked
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.quoteId).toBe(qid)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page.getByTestId('invoice-total')).toHaveText('$1,149')
})

test('new job form can pick a quote, which fills in customer, items and total', async ({ page, team }) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Picker Person')
  await page.getByPlaceholder('123 Main St, Garland').fill('9 Elm St')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.customer_name).toBe('Picker Person')
  // Let the app finish its own follow-up uploads (saving the customer and
  // linking the quote to it) before editing behind its back. Otherwise the
  // page re-uploads its still-draft copy over the edit below (seen on WebKit,
  // where Save navigates away before those uploads go out).
  await expect.poll(async () => (await admin.from('customers').select('id').eq('org_id', team.orgId).eq('id', `c_${qid}`).maybeSingle()).data?.id, { timeout: 15_000 }).toBe(`c_${qid}`)
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.data.customerId, { timeout: 15_000 }).toBe(`c_${qid}`)
  // Marked Approved by an older app version: Approved, but no approval record or job yet.
  const row = (await dbQuote(team.orgId, qid))!
  await admin.from('quotes').update({ data: { ...row.data, status: 'approved' } }).eq('org_id', team.orgId).eq('id', qid)
  await page.goto('/jobs/new')
  // The page only learns about the edit made behind its back when it syncs, so
  // retry: close the picker if a previous attempt left it open (it covers the
  // "Choose a quote" button), ask for a sync, reopen, and look for the quote.
  const sheet = page.locator('.sheet')
  await expect(async () => {
    if (await sheet.isVisible()) await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toBeHidden({ timeout: 2000 })
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.getByRole('button', { name: /Choose a quote/ }).click({ timeout: 3000 })
    await expect(sheet.getByRole('button', { name: /Picker Person/ })).toBeVisible({ timeout: 3000 })
  }).toPass({ timeout: 30_000 })
  await page.locator('.sheet').getByRole('button', { name: /Picker Person/ }).click()
  await page.getByRole('button', { name: /Lifetime DuraMaster/ }).click()
  await expect(page.getByTestId('linked-quote')).toContainText('Picker Person')
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Picker Person')
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue('9 Elm St')
  expect(money(await page.locator('.job-total').innerText())).toBe(1399)
})

test('Present opened in a second tab: the editor tab shows the approval and doesn’t overwrite it', async ({ page, context, team }) => {
  test.skip(context.browser()?.browserType().name() === 'webkit', 'WebKit test contexts can’t open a second tab')
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Two Tab')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Two Tab')
  const tab2 = await context.newPage()
  await tab2.goto(`/q/${id}/present`)
  // The second tab must not write until this one hands over, or its stale
  // copy of the quote would wipe the editor's unsynced changes.
  await expect(tab2.getByRole('alertdialog', { name: 'SquatchFlow is open in another tab' })).toBeVisible()
  await tab2.getByRole('button', { name: 'Use here' }).click()
  await signAndApprove(tab2)
  await expect(tab2.getByText('Approved by Two Tab')).toBeVisible()
  await tab2.close()
  // The editor tab, still open, picks it up without a reload.
  await expect(page.getByText('signed in person')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('link', { name: /View job/ })).toBeVisible()
  await page.getByPlaceholder('jane@email.com').fill('two@example.com') // keep editing in the old tab
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.email).toBe('two@example.com')
  const row = (await dbQuote(team.orgId, id))!
  expect(row.status).toBe('approved')
  expect(row.data.approval?.signedName).toBe('Two Tab')
})

test('owner can delete a job and its invoice; totals drop', async ({ page, team }) => {
  const name = `Delete Me ${rand()}`
  const jobId = await directJob(page, name, 77)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invId = page.url().split('/invoices/')[1]!
  await pay(page, 'Venmo')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.data.status).toBe('paid')
  const withIt = await dbPaidThisMonth(team.orgId)
  await expect.poll(() => paidThisMonth(page), { timeout: 15_000 }).toBe(withIt)
  await page.goto(`/jobs/${jobId}`)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await page.getByRole('button', { name: 'Delete job and invoice' }).click() // "this job is paid" warning
  await expect(page).toHaveURL('/jobs')
  await expect(page.getByText(name)).toHaveCount(0)
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.deleted).toBe(true)
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.deleted).toBe(true)
  expect(await dbPaidThisMonth(team.orgId)).toBe(Math.round((withIt - 77) * 100) / 100)
  await expect.poll(() => paidThisMonth(page), { timeout: 15_000 }).toBe(withIt - 77)
})

test('owner can delete an invoice made by mistake; the job goes back to Completed', async ({ page, team }) => {
  const jobId = await directJob(page, `Oops ${rand()}`, 0)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invId = page.url().split('/invoices/')[1]!
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.number).toBeTruthy() // uploaded
  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Delete this invoice?' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete invoice' }).last().click()
  await expect(page).toHaveURL(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-status')).toHaveText('Completed')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invId))?.deleted).toBe(true)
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


test('job date: picker and MM/DD/YYYY both populate and save reliably', async ({ page, team }) => {
  await page.addInitScript(() => {
    HTMLInputElement.prototype.showPicker = function () { (window as unknown as { __picker: boolean }).__picker = true }
  })
  await page.goto('/jobs/new')
  const field = page.locator('#job-date')
  // A finger tap opens the calendar; a mouse click doesn't (it would eat typing).
  await field.click()
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBeFalsy()
  await page.getByPlaceholder('Jane Smith').focus()
  await field.tap()
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBe(true)
  await page.locator('.native-picker').fill('2026-12-30')
  await expect(field).toHaveValue('2026-12-30')

  await page.getByPlaceholder('Jane Smith').fill('Typed Date')
  await page.getByPlaceholder(/Broken spring/).fill('Date regression')
  // Tomorrow, so the job shows "Tomorrow" whatever day the test runs; on a
  // Saturday, Monday instead (Sundays ask for confirmation, tested elsewhere).
  const t = new Date(); t.setDate(t.getDate() + 1)
  const sunday = t.getDay() === 0
  if (sunday) t.setDate(t.getDate() + 1)
  const pad = (n: number) => String(n).padStart(2, '0')
  await field.fill(`${pad(t.getMonth() + 1)}/${pad(t.getDate())}/${t.getFullYear()}`)
  // Save while the field is still focused: JobForm commits the typed text.
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  if (!sunday) await expect(page.getByText('Tomorrow')).toBeVisible()
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.scheduledDate).toBe(`${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`)
})
// The tests below use the browser's real calendar (no showPicker stub): the
// stub hid that an open desktop calendar swallowed every typed key.
async function startBlankJob(page: Page, name: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Create Job date')
}
async function createAndReadDate(page: Page, orgId: string) {
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByText('Not scheduled')).toHaveCount(0)
  const jobId = page.url().split('/jobs/')[1]!
  await expect.poll(async () => (await dbRow('jobs', orgId, jobId))?.data.scheduledDate ?? null).not.toBeNull()
  return (await dbRow('jobs', orgId, jobId))!.data.scheduledDate as string
}
test('Create Job: keyboard-typed date saves when Create is tapped with the field focused', async ({ page, team }) => {
  await startBlankJob(page, `Typed ${rand()}`)
  await page.locator('#job-date').click()
  await page.keyboard.type('12/10/2026')
  await expect(page.locator('#job-date')).toHaveValue('12/10/2026')
  await expect(page.locator('#job-date')).toBeFocused()
  expect(await createAndReadDate(page, team.orgId)).toBe('2026-12-10')
})
/** A day in the month the calendar opened on, other than the one it opened at. */
async function pickableDay(page: Page) {
  const cal = page.getByTestId('calendar')
  await expect(cal).toBeVisible()
  const focused = await cal.locator('.cal-day:focus').getAttribute('data-date')
  const days = await cal.locator('.cal-day:not(.out):not(.sun)').evaluateAll((els) => els.map((e) => e.getAttribute('data-date')!))
  return days.find((d) => d !== focused)!
}
test('Create Job: a day clicked with the mouse in the calendar fills the field and saves', async ({ page, team }) => {
  await startBlankJob(page, `Clicked ${rand()}`)
  await page.getByRole('button', { name: 'Open calendar' }).click()
  const iso = await pickableDay(page)
  // A real mouse press/release on the day: the path that used to close without a date.
  const box = (await page.locator(`.cal-day[data-date="${iso}"]`).boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.up()
  await expect(page.getByTestId('calendar')).toHaveCount(0)
  await expect(page.locator('#job-date')).toHaveValue(iso)
  expect(await createAndReadDate(page, team.orgId)).toBe(iso)
})
test('Create Job: the calendar works from the keyboard and can change month', async ({ page, team }) => {
  await startBlankJob(page, `Keyed ${rand()}`)
  await page.getByRole('button', { name: 'Open calendar' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar')).toBeVisible()
  await page.keyboard.press('PageDown')
  await page.keyboard.press('ArrowRight')
  if (new Date(`${await page.locator('.cal-day:focus').getAttribute('data-date')}T12:00:00`).getDay() === 0) await page.keyboard.press('ArrowRight')
  const want = await page.locator('.cal-day:focus').getAttribute('data-date')
  await page.keyboard.press('Enter')
  await expect(page.locator('#job-date')).toHaveValue(want!)
  await expect(page.getByRole('button', { name: 'Open calendar' })).toBeFocused()
  // Escape closes without changing anything.
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('calendar')).toHaveCount(0)
  await expect(page.locator('#job-date')).toHaveValue(want!)
  expect(await createAndReadDate(page, team.orgId)).toBe(want)
})
test('Create Job: clicking elsewhere closes the calendar without setting a date; a finger tap on the button uses the native picker', async ({ page }) => {
  await page.addInitScript(() => {
    HTMLInputElement.prototype.showPicker = function () { (window as unknown as { __picker: boolean }).__picker = true }
  })
  await startBlankJob(page, `Away ${rand()}`)
  await page.getByRole('button', { name: 'Open calendar' }).click()
  await expect(page.getByTestId('calendar')).toBeVisible()
  await page.getByPlaceholder('Jane Smith').click()
  await expect(page.getByTestId('calendar')).toHaveCount(0)
  await expect(page.locator('#job-date')).toHaveValue('')
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBeFalsy()
  await page.getByRole('button', { name: 'Open calendar' }).tap()
  expect(await page.evaluate(() => (window as unknown as { __picker?: boolean }).__picker)).toBe(true)
  await expect(page.getByTestId('calendar')).toHaveCount(0)
})
test('Edit job: a day clicked with the mouse in the calendar saves', async ({ page, team }) => {
  await startBlankJob(page, `EditCal ${rand()}`)
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('link', { name: 'Edit' }).click()
  await page.getByRole('button', { name: 'Open calendar' }).click()
  const iso = await pickableDay(page)
  await page.locator(`.cal-day[data-date="${iso}"]`).click()
  await expect(page.locator('#job-date')).toHaveValue(iso)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.scheduledDate).toBe(iso)
})
test('Create Job: a picker value with no input/change event is still saved', async ({ page, team }) => {
  await startBlankJob(page, `Silent ${rand()}`)
  await page.locator('.native-picker').evaluate((el: HTMLInputElement) => { el.value = '2026-12-11' })
  expect(await createAndReadDate(page, team.orgId)).toBe('2026-12-11')
})

test('deposit and partial payments: part paid, then paid in full', async ({ page, team }) => {
  const jobId = await directJob(page, `Deposit ${rand()}`, 1000)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!
  await page.getByRole('button', { name: 'Request deposit' }).click()
  await page.getByRole('button', { name: 'Percentage' }).click()
  await page.getByLabel('Deposit value').fill('25')
  await page.getByRole('button', { name: 'Save deposit' }).click()
  await expect(page.getByText('Deposit requested')).toBeVisible()
  const depositBtn = page.getByRole('button', { name: 'Change deposit' })
  await expect(depositBtn).toHaveClass(/next/)
  await expect(page.getByTestId('bar-due')).toHaveText('$1,000')
  await pay(page, 'Cash', 250)
  await expect(page.getByTestId('invoice-status')).toHaveText('Part paid')
  await expect(page.getByTestId('balance-row')).toHaveText('$750')
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.status).toBe('invoiced')
  await expect(page.getByTestId('bar-due')).toHaveText('$750')
  await page.getByRole('button', { name: 'Record payment' }).click()
  await expect(page.getByRole('button', { name: /^Record \$/ })).toContainText('$750')
  await page.getByRole('radio', { name: 'Check' }).click()
  await page.getByRole('button', { name: /^Record \$/ }).click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.payments?.length).toBe(2)
  const inv = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(inv.data.payments.map((x: { amount: number }) => x.amount)).toEqual([250, 750])
  expect(inv.data.payment).toMatchObject({ method: 'check', amount: 1000 })
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.status).toBe('paid')
})
