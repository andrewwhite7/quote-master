// Jobs v1: approved quote → job → invoice → payment, and the money stats.
// Emails are written to e2e/.outbox (nothing is really sent).
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, admin, createUser, newQuote, dbQuote, signAndApprove } from './fixtures'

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
  await page.getByRole('button', { name: 'Mark paid' }).click()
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

  // 2. Create job: customer, address, approved option and total carry over.
  await page.goto(`/q/${qid}`)
  await page.getByRole('link', { name: /Create job/ }).click()
  await expect(page).toHaveURL(/\/jobs\/new\?quote=/)
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Job Person')
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue('12 Oak Ln, Garland')
  expect(money(await page.locator('.job-total').innerText())).toBe(approvedTotal)

  // 3. Assign to a team member from the team list.
  const who = page.getByLabel('Assigned to')
  await expect(who.locator('option', { hasText: techName })).toHaveCount(1)
  await expect(who.locator('option', { hasText: 'Unassigned' })).toHaveCount(1)
  await who.selectOption({ label: techName })

  // 4. Sunday: warned right away, and again before saving.
  const date = page.locator('#job-date')
  await date.fill(day(nextWeekday(0)))
  await expect(page.getByRole('alert').filter({ hasText: 'closed on Sundays' })).toBeVisible()
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page.getByRole('alertdialog', { name: 'True Safe is closed Sundays' })).toBeVisible()
  await page.getByRole('button', { name: 'Pick another day' }).click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect(page).toHaveURL(/\/jobs\/new/) // nothing saved
  const monday = day(nextWeekday(1))
  await date.fill(monday)
  await expect(page.getByRole('alert').filter({ hasText: 'closed on Sundays' })).toHaveCount(0)
  await page.getByRole('button', { name: '8–10 AM' }).click()
  await expect(page.getByRole('checkbox', { name: /Send confirmation email/ })).toBeChecked() // on by default
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!

  // Booking confirmation: date, arrival window, address.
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
  await expect(page.getByTestId('job-status')).toHaveText('In Progress')
  await page.getByRole('button', { name: /Complete & invoice/ }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invId = page.url().split('/invoices/')[1]!.split('?')[0]!
  await expect(page.getByTestId('invoice-status')).toHaveText('Unpaid')
  expect(money(await page.getByTestId('invoice-total').innerText())).toBe(approvedTotal) // invoice total = quote total

  // 6. Full payment only.
  await pay(page, 'Cash', 100)
  await expect(page.getByRole('alert')).toContainText('Partial payments aren’t supported yet')
  await page.getByRole('spinbutton', { name: 'Amount' }).fill(String(approvedTotal))
  await page.getByRole('button', { name: 'Mark paid' }).click()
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
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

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
