// Warranty register: completing a job creates the coverage record; the
// register finds it by phone or address; a tech can log a claim and book
// the visit but never edit terms; an office override sticks, and a voided
// record never regenerates.
//
// Requires supabase/migrations/20261209120000_warranty_register.sql applied
// to the test database — until then every test here fails at the first
// warranties query, by design (the pilot migration is applied on dev only,
// as a gated step).
import type { Browser, Page, TestInfo } from '@playwright/test'
import { isolatedTest as test, expect, admin, createUser, newQuote, dbQuote, signIn, type Team } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

const jobsFor = async (orgId: string, quoteId: string) =>
  (await admin.from('jobs').select('id, data, deleted').eq('org_id', orgId).eq('deleted', false)).data!
    .filter((j) => j.data.quoteId === quoteId)

const dbWarranty = async (orgId: string, id: string) => {
  const { data } = await admin.from('warranties').select('*').eq('org_id', orgId).eq('id', id).maybeSingle()
  return data
}

async function savedQuote(page: Page, orgId: string, name: string, phone: string) {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill(phone)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(orgId, id))?.customer_name).toBe(name)
  return id
}

/** Approve the Lifetime option by mark-approved and complete the job; returns the warranty record id. */
async function approvedAndCompleted(page: Page, team: Team, name: string, phone: string) {
  const qid = await savedQuote(page, team.orgId, name, phone)
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  // Let the sent revision reach the server before approval starts another sync.
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.status).toBe('sent')
  await page.getByRole('button', { name: 'Mark approved', exact: true }).click()
  const sheet = page.getByRole('alertdialog', { name: /Mark quote #\d+ approved/ })
  await sheet.getByRole('radio', { name: /Lifetime DuraMaster/ }).click()
  await sheet.getByRole('button', { name: /Mark approved/ }).click()
  await expect(page.getByRole('link', { name: /View job/ })).toBeVisible()
  await expect.poll(async () => (await jobsFor(team.orgId, qid)).length, { timeout: 20_000 }).toBe(1)
  const [job] = await jobsFor(team.orgId, qid)
  await page.getByRole('link', { name: /View job/ }).click()
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const wid = `w_${job!.id}`
  await expect.poll(async () => (await dbWarranty(team.orgId, wid))?.id).toBe(wid)
  return { qid, jobId: job!.id, wid }
}

test('completing a job generates the record: lifetime springs, found by phone and on the customer page', async ({ page, team }) => {
  const name = `Warranty Owner ${rand()}`
  const { wid } = await approvedAndCompleted(page, team, name, '469-555-0177')
  const row = (await dbWarranty(team.orgId, wid))!
  expect(row.data.source).toBe('job')
  expect(row.data.components).toHaveLength(1)
  expect(row.data.components[0]).toMatchObject({ category: 'springs', coverage: 'covered', lifetime: true, termMonths: null, expiresAt: null })

  // The register finds it by phone digits, and the row shows the coverage.
  await page.goto('/warranties')
  await page.getByPlaceholder('Search name, phone, address').fill('5550177')
  await expect(page.getByRole('link', { name: new RegExp(name) })).toBeVisible()
  await expect(page.getByText('Springs · Lifetime')).toBeVisible()
  await page.getByRole('link', { name: new RegExp(name) }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect(page.getByText('Lifetime', { exact: true }).first()).toBeVisible()

  // The customer page carries the same record in its Warranties section.
  const customerId = row.data.customerId as string
  await page.goto(`/customers/${customerId}`)
  await expect(page.locator('.section-title', { hasText: 'Warranties' })).toBeVisible()
  await expect(page.getByText('Springs · Lifetime')).toBeVisible()
})

async function techPage(browser: Browser, team: Team, info: TestInfo) {
  const tech = await createUser(team, 'tech', `tech-warranties-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await signIn(page, tech.email)
  return { tech, page, ctx }
}

test('a tech can log a claim and book the visit, but cannot edit terms or void', async ({ page, team, browser }, info) => {
  const name = `Warranty Tech ${rand()}`
  const { wid } = await approvedAndCompleted(page, team, name, '469-555-0131')
  const { page: tp, ctx } = await techPage(browser, team, info)

  await tp.goto(`/warranties/${wid}`)
  await expect(tp.getByRole('heading', { name })).toBeVisible()
  // No office controls, and no money anywhere on the record.
  await expect(tp.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
  await expect(tp.getByText('Void this warranty')).toHaveCount(0)
  await expect(tp.getByText('$')).toHaveCount(0)

  await tp.getByRole('button', { name: '+ Log a claim' }).click()
  await tp.getByPlaceholder("e.g. Spring snapped, door won't open").fill('Spring snapped, door stuck shut')
  await tp.getByRole('button', { name: 'Log claim', exact: true }).click()
  await expect.poll(async () => (await dbWarranty(team.orgId, wid))?.data.claims.length).toBe(1)

  await tp.getByRole('button', { name: 'Book claim visit' }).click()
  await expect(tp).toHaveURL(/\/jobs\//)
  await expect.poll(async () => (await dbWarranty(team.orgId, wid))?.data.claims[0]?.visitJobId).toBeTruthy()
  await ctx.close()
})

test('an office override re-times a term, and a voided record does not regenerate', async ({ page, team }) => {
  const name = `Warranty Edit ${rand()}`
  const { wid } = await approvedAndCompleted(page, team, name, '469-555-0119')

  await page.goto(`/warranties/${wid}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  // Lifetime → a fixed 36-month term (the hand-override path).
  // The caption wraps the <select>, so Playwright's exact getByLabel text
  // also includes every option ("Coverage type Set term Lifetime …") and
  // never matches. The combobox's accessible name is just "Coverage type".
  await page.getByRole('combobox', { name: 'Coverage type', exact: true }).selectOption('months')
  await page.getByLabel('Term (months)').fill('36')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(async () => (await dbWarranty(team.orgId, wid))?.data.components[0]?.termMonths).toBe(36)
  const edited = (await dbWarranty(team.orgId, wid))!
  expect(edited.data.edited).toBe(true)
  expect(edited.data.components[0].expiresAt).toBeTruthy()

  await page.getByText('Void this warranty').click()
  await page.getByPlaceholder('e.g. Sale unwound and refunded').fill('Job was a test entry')
  await page.getByRole('button', { name: 'Void warranty' }).click()
  await expect.poll(async () => (await dbWarranty(team.orgId, wid))?.data.voidedAt).toBeTruthy()

  // Reloading (which runs the reconcile pass) must not bring it back.
  await page.goto('/warranties')
  await expect(page.getByRole('link', { name: new RegExp(name) }).getByText('Voided')).toBeVisible()
  const rows = (await admin.from('warranties').select('id').eq('org_id', team.orgId).eq('id', wid)).data!
  expect(rows).toHaveLength(1)
})
