// Card payments (Stripe Checkout, test mode). The app's server talks to a
// local Stripe stand-in (e2e/fake-stripe.mjs) that behaves like Stripe's test
// cards and signs webhooks the way Stripe does. Nothing reaches Stripe.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import type { Browser, Page } from '@playwright/test'
import { test, expect, admin, customerPhone, confirmClosedDay, holds } from './fixtures'

const STRIPE = 'http://localhost:3457'

// These tests cover the legacy path (the platform Stripe account), so the
// worker's company gets the explicit legacy flag. Only the service role can set it.
test.beforeEach(async ({ team }) => {
  await admin.from('organizations').update({ stripe_use_platform_account: true }).eq('id', team.orgId)
})
const rand = () => Math.random().toString(36).slice(2, 8)
const money = (s: string) => Number(s.replace(/[^\d.-]/g, ''))
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
interface Mail { to: string[], subject: string, text: string, html: string }
const mailTo = (addr: string): Mail[] => existsSync('e2e/.outbox')
  ? readdirSync('e2e/.outbox').map((f) => JSON.parse(readFileSync(`e2e/.outbox/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr))
  : []

const dbRow = async (table: 'jobs' | 'invoices', orgId: string, id: string) =>
  (await admin.from(table).select('*').eq('org_id', orgId).eq('id', id).maybeSingle()).data
async function dbPaidThisMonth(orgId: string) {
  const { data } = await admin.from('invoices').select('data').eq('org_id', orgId).eq('deleted', false).throwOnError()
  const now = new Date()
  return Math.round((data ?? []).reduce((t, r) => {
    const p = r.data.payment
    if (r.data.status !== 'paid' || !p) return t
    const d = new Date(p.at)
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() ? t + p.amount : t
  }, 0) * 100) / 100
}
async function dbCollectedThisMonth(orgId: string) {
  const { data } = await admin.from('invoices').select('data').eq('org_id', orgId).eq('deleted', false)
  const now = new Date()
  return Math.round((data ?? []).reduce((total, row) => {
    const payments = row.data.payments?.length ? row.data.payments : row.data.payment ? [row.data.payment] : []
    return total + payments.reduce((sum: number, payment: { amount: number, at: string }) => {
      const date = new Date(payment.at)
      return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() ? sum + payment.amount : sum
    }, 0)
  }, 0) * 100) / 100
}
async function paidThisMonth(page: Page) {
  await page.goto('/')
  return money(await page.getByTestId('paid-this-month').innerText())
}
const sessionsFor = async (invoiceId: string) =>
  ((await (await fetch(`${STRIPE}/__test/sessions`)).json()) as Array<{ id: string, status: string, eventId: string | null, metadata: { invoiceId?: string } }>)
    .filter((s) => s.metadata.invoiceId === invoiceId)

/** A job with one line, invoiced. Returns ids, and leaves the page on the invoice. */
async function invoiced(page: Page, price: number, email = '') {
  const name = `Card Payer ${rand()}`
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: async (d: ShareData) => { (window as unknown as { __shared: ShareData }).__shared = d }, configurable: true })
  })
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  if (email) await page.getByPlaceholder('jane@email.com').fill(email)
  await page.getByPlaceholder(/Broken spring/).fill('Spring replacement')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('High-Cycle Springs - Pair')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill(String(price))
  await page.locator('#job-date').fill(day(new Date()))
  if (email) await page.getByRole('checkbox', { name: /Send confirmation email/ }).uncheck()
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  return { name, jobId, invoiceId }
}
async function payLink(page: Page) {
  await page.getByRole('button', { name: /Share or copy pay link/ }).click()
  await expect(page.getByTestId('pay-link-sheet')).toBeVisible()
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  await page.getByTestId('share-pay-link').click()
  const h = await page.waitForFunction(() => (window as unknown as { __shared?: ShareData }).__shared?.url)
  const url = await h.jsonValue() as string
  expect(url).toMatch(/\/pay\/[A-Za-z0-9_-]{16,40}$/)
  return url
}
async function customer(browser: Browser, info: { project: { use: unknown } }) {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  return customerPhone(browser, use)
}
/** On Stripe's checkout page: type a card and submit. */
async function enterCard(c: Page, card: string) {
  await c.getByLabel('Card number').fill(card)
  await c.getByLabel('Expiry').fill('12 / 34')
  await c.getByLabel('CVC').fill('123')
  await c.getByRole('button', { name: 'Pay', exact: true }).click()
}


test('card 4242 pays: webhook marks invoice and job Paid, and Paid this month goes up by the total', async ({ page, browser, team }, info) => {
  const { jobId, invoiceId } = await invoiced(page, 1149)
  // From the database: the home screen may not have finished its first sync yet.
  const before = await dbPaidThisMonth(team.orgId)
  const url = await payLink(page)

  const c = await customer(browser, info)
  await c.goto(url)
  await expect(c.getByTestId('pay-status')).toHaveText('Due')
  await expect(c.getByTestId('pay-total')).toHaveText('$1,149')
  await expect(c.getByText('High-Cycle Springs - Pair')).toBeVisible()
  await c.getByRole('button', { name: 'Pay $1,149' }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//) // Stripe's hosted page
  await expect(c.getByRole('heading', { name: 'Pay $1149.00' })).toBeVisible() // exact invoice total
  await enterCard(c, '4242 4242 4242 4242')
  await expect(c).toHaveURL(/\/pay\/.+\?paid=1/)
  await expect(c.getByRole('heading', { name: 'Paid in full' })).toBeVisible({ timeout: 15_000 })
  await expect(c.getByTestId('pay-status')).toHaveCount(0)
  await expect(c.getByRole('button', { name: /^Pay/ })).toHaveCount(0)

  const inv = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(inv.data).toMatchObject({ status: 'paid', payment: { method: 'card', amount: 1149, by: 'stripe' } })
  expect(inv.data.stripe.sessionId).toMatch(/^cs_test_/)
  expect(inv.data.stripe.paymentIntentId).toMatch(/^pi_/)
  expect((await dbRow('jobs', team.orgId, jobId))!.data.status).toBe('paid')

  // The owner's app catches up without anyone recording anything.
  await expect.poll(() => paidThisMonth(page), { timeout: 20_000 }).toBe(before + 1149)
  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByTestId('job-status')).toHaveText('Paid')
  await page.goto(`/invoices/${invoiceId}`)
  await expect(page.getByText(/Paid in full · \$1,149 by Card/)).toBeVisible()
  await expect(page.getByText(/recorded by Stripe/)).toBeVisible()

  // Paid link: shows Paid, no way to pay again (page or API).
  const again = await customer(browser, info)
  await again.goto(url)
  await expect(again.getByRole('heading', { name: 'Paid in full' })).toBeVisible()
  await expect(again.getByTestId('pay-status')).toHaveCount(0)
  await expect(again.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
  const token = url.split('/pay/')[1]
  expect((await again.request.post(`/api/public/pay/${token}/checkout`)).status()).toBe(409)
})


test('a declined card leaves the invoice Unpaid and records no payment', async ({ page, browser, team }, info) => {
  // Earlier tests on this worker may already have collected money.
  const before = await dbPaidThisMonth(team.orgId)
  const { invoiceId } = await invoiced(page, 180)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $180' }).click()
  await enterCard(c, '4000000000009995')
  await expect(c.getByText(/insufficient funds/i)).toBeVisible({ timeout: 15_000 })
  await expect(c.getByRole('heading', { name: 'Paid in full' })).toHaveCount(0)
  // Nothing was recorded on the server, and the money total did not move.
  const row = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(row.data.status).not.toBe('paid')
  expect(row.data.payment).toBeUndefined()
  expect(row.data.payments ?? []).toHaveLength(0)
  expect(await dbPaidThisMonth(team.orgId)).toBe(before)
  await page.reload()
  await expect(page.getByText(/Unpaid/).first()).toBeVisible()
})

test('the same webhook event delivered again doesn’t double-count; forged events are refused', async ({ page, browser, team }, info) => {
  const { invoiceId } = await invoiced(page, 300)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $300' }).click()
  await enterCard(c, '4242424242424242')
  await expect(c.getByRole('heading', { name: 'Paid in full' })).toBeVisible({ timeout: 15_000 })
  await expect(c.getByTestId('pay-status')).toHaveCount(0)
  const total = await dbPaidThisMonth(team.orgId)
  const first = (await dbRow('invoices', team.orgId, invoiceId))!.data.payment

  const [s] = await sessionsFor(invoiceId)
  for (let i = 0; i < 3; i++) {
    const r = await (await fetch(`${STRIPE}/__test/redeliver/${s!.eventId}`, { method: 'POST' })).json() as { status: number, body: string }
    expect(r.status).toBe(200) // acknowledged, so Stripe stops retrying
    expect(JSON.parse(r.body).outcome).toBe('replay')
  }
  expect(await dbPaidThisMonth(team.orgId)).toBe(total)
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.payment).toEqual(first)
  expect((await admin.from('stripe_events').select('outcome').eq('id', s!.eventId!).single()).data!.outcome).toBe('paid')

  // Wrong signature: rejected before anything is read.
  const forged = await (await fetch(`${STRIPE}/__test/forge/${s!.eventId}`, { method: 'POST' })).json() as { status: number }
  expect(forged.status).toBe(400)
  await expect.poll(() => paidThisMonth(page), { timeout: 20_000 }).toBe(total)
})


test('coming back with ?paid=1 alone doesn’t mark anything paid', async ({ page, browser, team }, info) => {
  const { invoiceId } = await invoiced(page, 150)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(`${url}?paid=1&session_id=cs_test_made_up`)
  await expect(c.getByTestId('pay-status')).toHaveText('Due', { timeout: 15_000 })
  await holds(async () => (await c.getByTestId('pay-status').innerText()).trim(), 'Due', 4_000)
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.status).toBe('unpaid')
})


test('a made-up or other invoice’s session id doesn’t count as paid', async ({ page, browser }, info) => {
  const a = await invoiced(page, 40)
  const urlA = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(urlA)
  await c.getByRole('button', { name: 'Pay $40' }).click()
  await enterCard(c, '4242424242424242')
  await expect(c.getByRole('heading', { name: 'Paid in full' })).toBeVisible({ timeout: 15_000 })
  await expect(c.getByTestId('pay-status')).toHaveCount(0)
  const [paidSession] = await sessionsFor(a.invoiceId)
  // Invoice B, with invoice A's paid session id in the return address.
  await page.goto('/')
  const b = await invoiced(page, 41)
  const urlB = await payLink(page)
  const token = urlB.split('/pay/')[1]
  const r = await c.request.get(`/api/public/pay/${token}/session?id=${paidSession!.id}`)
  expect(await r.json()).toMatchObject({ stripePaid: false })
  void b
})

test('paid by hand, then a card payment arrives: no second payment, the invoice is flagged', async ({ page, browser, team }, info) => {
  const { invoiceId } = await invoiced(page, 400)
  const url = await payLink(page)
  // Customer opens Stripe checkout…
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $400' }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//)
  // …meanwhile the tech takes cash and records it.
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: 'Cash' }).click()
  await page.getByRole('button', { name: /^Record \$/ }).click()
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.payment?.method).toBe('cash')
  const total = await dbPaidThisMonth(team.orgId)
  // Then the card payment completes anyway.
  await enterCard(c, '4242424242424242')
  const inv = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(inv.data.payment).toMatchObject({ method: 'cash', amount: 400 }) // the first payment stands
  expect(inv.data.stripeDuplicates).toHaveLength(1)
  expect(inv.data.stripeDuplicates[0]).toMatchObject({ amount: 400 })
  expect(await dbPaidThisMonth(team.orgId)).toBe(total) // not counted twice
  await page.reload()
  await expect(page.getByRole('alert')).toContainText('Paid twice')
})

test('starting checkout twice leaves only one session that can be paid', async ({ page, browser }, info) => {
  const { invoiceId } = await invoiced(page, 60)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $60' }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $60' }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//)
  const s = await sessionsFor(invoiceId)
  expect(s.filter((x) => x.status === 'open')).toHaveLength(1)
  expect(s.filter((x) => x.status === 'expired')).toHaveLength(1)
})

test('deleting a part-paid invoice requires confirmation and removes its payment from Home', async ({ page, team }) => {
  const before = await dbCollectedThisMonth(team.orgId)
  await expect.poll(() => paidThisMonth(page), { timeout: 20_000 }).toBe(before)
  const { invoiceId, jobId } = await invoiced(page, 100)
  await page.getByRole('button', { name: /Record payment/ }).click()
  await page.getByRole('radio', { name: 'Cash' }).click()
  await page.getByRole('spinbutton', { name: 'Amount' }).fill('40')
  await page.getByRole('button', { name: /^Record \$/ }).click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Part paid')
  await expect.poll(() => dbCollectedThisMonth(team.orgId)).toBe(before + 40)
  await expect.poll(() => paidThisMonth(page)).toBe(before + 40)

  await page.goto(`/invoices/${invoiceId}`)
  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Delete a part-paid invoice?' })).toContainText('$40 recorded')
  await page.getByRole('button', { name: 'Keep it' }).click()
  await expect(page).toHaveURL(`/invoices/${invoiceId}`)
  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await page.getByRole('button', { name: 'Delete invoice' }).last().click()
  await expect(page).toHaveURL(`/jobs/${jobId}`)
  await expect.poll(() => dbCollectedThisMonth(team.orgId)).toBe(before)
  await expect.poll(() => paidThisMonth(page)).toBe(before)
  await expect.poll(async () => {
    const row = await dbRow('invoices', team.orgId, invoiceId)
    return !row || row.deleted
  }).toBe(true)
})


test('completing a job creates an invoice, sharing adds a separate Sent event on both pages', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const { jobId, invoiceId } = await invoiced(page, 100)
  const timeline = page.getByTestId('invoice-timeline')
  for (const path of [`/jobs/${jobId}`, `/invoices/${invoiceId}`]) {
    await page.goto(path)
    await expect(timeline.locator('strong')).toHaveText(['Invoiced'])
    await expect(timeline.locator('time')).toHaveCount(1)
  }
  await expect(page.getByTestId('send-status')).toContainText('Not sent yet')
  await payLink(page)
  await expect(page.getByTestId('send-status')).toContainText('Sent by link')
  for (const path of [`/invoices/${invoiceId}`, `/jobs/${jobId}`]) {
    await page.goto(path)
    await expect(timeline.locator('strong')).toHaveText(['Invoiced', 'Sent by link'])
    await expect(timeline.locator('time')).toHaveCount(2)
    await expect(timeline.locator('ol')).toHaveCSS('padding-inline-start', '0px')
    const lines = await timeline.locator('strong').last().evaluate(el => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getClientRects().length
    })
    expect(lines).toBe(1)
  }
})
