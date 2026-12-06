// Card payments (Stripe Checkout, test mode). The app's server talks to a
// local Stripe stand-in (e2e/fake-stripe.mjs) that behaves like Stripe's test
// cards and signs webhooks the way Stripe does. Nothing reaches Stripe.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import type { Browser, Page } from '@playwright/test'
import { test, expect, admin, customerPhone } from './fixtures'

const STRIPE = 'http://localhost:3457'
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
  const { data } = await admin.from('invoices').select('data').eq('org_id', orgId).eq('deleted', false)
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
  // On a closed day (Sundays by default) the form asks before scheduling.
  // Confirm it, so these tests also pass when they happen to run on one.
  const closedDay = page.getByRole('alertdialog').getByRole('button', { name: /anyway$/ })
  if (await closedDay.waitFor({ timeout: 1500 }).then(() => true, () => false)) await closedDay.click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  return { name, jobId, invoiceId }
}
async function payLink(page: Page) {
  await page.getByRole('button', { name: /Share or copy pay link/ }).click()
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
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 15_000 })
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
  await expect(again.getByTestId('pay-status')).toHaveText('Paid')
  await expect(again.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
  const token = url.split('/pay/')[1]
  expect((await again.request.post(`/api/public/pay/${token}/checkout`)).status()).toBe(409)
})

test('card 4000…9995 (insufficient funds) is declined: invoice stays Unpaid and Pay is still offered', async ({ page, browser, team }, info) => {
  const { invoiceId } = await invoiced(page, 245)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $245' }).click()
  await enterCard(c, '4000 0000 0000 9995')
  await expect(c.getByRole('alert')).toContainText('insufficient funds')
  await c.getByRole('link', { name: 'Back' }).click() // leave checkout
  await expect(c).toHaveURL(/\/pay\/.+\?canceled=1/)
  await expect(c.getByText('Payment canceled. You haven’t been charged.')).toBeVisible()
  await expect(c.getByTestId('pay-status')).toHaveText('Due')
  await expect(c.getByRole('button', { name: 'Pay $245' })).toBeEnabled()
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.status).toBe('unpaid')
})

test('card 4000 0025 0000 3155 needs authentication, then pays', async ({ page, browser, team }, info) => {
  const { invoiceId, jobId } = await invoiced(page, 89)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $89' }).click()
  await enterCard(c, '4000 0025 0000 3155')
  await expect(c.getByText('Your bank needs you to confirm this payment.')).toBeVisible()
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.status).toBe('unpaid') // not yet
  await c.getByRole('button', { name: 'Complete authentication' }).click()
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 15_000 })
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.payment).toMatchObject({ method: 'card', amount: 89 })
  expect((await dbRow('jobs', team.orgId, jobId))!.data.status).toBe('paid')
})

test('the same webhook event delivered again doesn’t double-count; forged events are refused', async ({ page, browser, team }, info) => {
  const { invoiceId } = await invoiced(page, 300)
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $300' }).click()
  await enterCard(c, '4242424242424242')
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 15_000 })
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
  await expect(c.getByText(/Confirming your payment/)).toBeVisible()
  await c.waitForTimeout(5000)
  await expect(c.getByTestId('pay-status')).toHaveText('Due')
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.status).toBe('unpaid')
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

test('the invoice email has a Pay button to the pay link', async ({ page }) => {
  const email = `payer-${rand()}@example.com`
  await invoiced(page, 520, email)
  await page.getByRole('button', { name: /Email invoice with Pay button/ }).click()
  await expect(page.locator('.app-toast', { hasText: `Invoice emailed to ${email}` })).toBeVisible()
  const [m] = mailTo(email).filter((x) => x.subject.startsWith('Invoice INV-'))
  expect(m!.subject).toMatch(/\$520$/)
  const url = m!.text.match(/Pay online: (\S+\/pay\/[A-Za-z0-9_-]+)/)?.[1]
  expect(url).toBeTruthy()
  expect(m!.html).toContain(`href="${url}"`)
  expect(m!.html).toContain('Pay $520')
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

test('slow webhook: after paying, the page keeps confirming and never offers Pay again', async ({ page, browser, team }, info) => {
  test.setTimeout(90_000)
  const { invoiceId } = await invoiced(page, 175)
  const url = await payLink(page)
  await fetch(`${STRIPE}/__test/delay/${invoiceId}?ms=35000`, { method: 'POST' }) // Stripe's notification takes 35s
  const c = await customer(browser, info)
  await c.goto(url)
  await c.getByRole('button', { name: 'Pay $175' }).click()
  await enterCard(c, '4242424242424242')
  await expect(c).toHaveURL(/\?paid=1&session_id=cs_test_/)
  await expect(c.getByText('Payment received. Finishing up…')).toBeVisible({ timeout: 10_000 })
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.status).toBe('unpaid') // only the webhook marks it paid
  // The whole time the webhook is on its way: no Pay button, no "not received" message.
  for (let t = 0; t < 25; t += 5) {
    await c.waitForTimeout(5000)
    await expect(c.getByRole('button', { name: /^Pay/ })).toHaveCount(0)
    await expect(c.getByText(/couldn’t confirm/)).toHaveCount(0)
  }
  await expect(c.getByText(/No need to pay again/)).toBeVisible()
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 30_000 })
})

test('a made-up or other invoice’s session id doesn’t count as paid', async ({ page, browser }, info) => {
  const a = await invoiced(page, 40)
  const urlA = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(urlA)
  await c.getByRole('button', { name: 'Pay $40' }).click()
  await enterCard(c, '4242424242424242')
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 15_000 })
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

test('owner can delete a PAID invoice after an in-app warning (no browser pop-up needed)', async ({ page, team }) => {
  const { invoiceId, jobId } = await invoiced(page, 100)
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: 'Cash' }).click()
  await page.getByRole('button', { name: /^Record \$/ }).click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.status).toBe('paid') // uploaded
  // Browsers that block pop-ups: confirm() returns false. The app mustn't depend on it.
  await page.evaluate(() => { window.confirm = () => false })
  await page.getByRole('button', { name: 'Delete invoice' }).click()
  await expect(page.getByRole('alertdialog', { name: 'Delete a paid invoice?' })).toContainText('removes it from Paid this month')
  await page.getByRole('button', { name: 'Delete invoice' }).last().click()
  await expect(page).toHaveURL(`/jobs/${jobId}`)
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.deleted).toBe(true)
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

test('owner can delete a PAID job after an in-app warning', async ({ page, team }) => {
  const { invoiceId, jobId } = await invoiced(page, 100)
  await page.getByRole('button', { name: 'Record payment' }).click()
  await page.getByRole('radio', { name: 'Zelle' }).click()
  await page.getByRole('button', { name: /^Record \$/ }).click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.status).toBe('paid') // uploaded
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.status).toBe('paid')
  await page.goto(`/jobs/${jobId}`)
  await page.evaluate(() => { window.confirm = () => false })
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await expect(page.getByRole('alertdialog', { name: 'Delete a paid job?' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete job and invoice' }).click()
  await expect(page).toHaveURL('/jobs')
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.deleted).toBe(true)
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.deleted).toBe(true)
})


test('deposit by card, then the balance: part paid in between, paid in full after', async ({ page, browser, team }, info) => {
  const before = await dbPaidThisMonth(team.orgId)
  const { invoiceId, jobId } = await invoiced(page, 1000)
  await page.getByRole('button', { name: 'Request deposit' }).click()
  await page.getByRole('button', { name: 'Percentage' }).click()
  await page.getByLabel('Deposit value').fill('25')
  await page.getByRole('button', { name: 'Save deposit' }).click()
  const url = await payLink(page)
  const c = await customer(browser, info)
  await c.goto(url)
  await expect(c.getByText('Deposit requested: $250')).toBeVisible()
  const dep = c.getByRole('radio', { name: /Pay deposit/ })
  await expect(dep).toBeVisible({ timeout: 15_000 })
  await dep.click()
  await c.getByRole('button', { name: 'Pay $250', exact: true }).click()
  await expect(c).toHaveURL(/localhost:3457\/checkout\//)
  await enterCard(c, '4242424242424242')
  await expect(c.getByTestId('pay-status')).toHaveText('Part paid', { timeout: 15_000 })
  await expect(c.getByRole('button', { name: 'Pay $750' })).toBeVisible()
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.status).toBe('partial')
  let inv = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(inv.data.status).toBe('partial')
  expect(inv.data.payments.map((x: { amount: number }) => x.amount)).toEqual([250])
  expect((await dbRow('jobs', team.orgId, jobId))!.data.status).toBe('invoiced')

  await c.getByRole('button', { name: 'Pay $750' }).click()
  await expect(c.getByRole('heading', { name: 'Pay $750.00' })).toBeVisible() // balance only
  await enterCard(c, '4242424242424242')
  await expect(c.getByTestId('pay-status')).toHaveText('Paid', { timeout: 15_000 })
  inv = (await dbRow('invoices', team.orgId, invoiceId))!
  expect(inv.data.status).toBe('paid')
  expect(inv.data.payments.map((x: { amount: number }) => x.amount)).toEqual([250, 750])
  expect(inv.data.payment).toMatchObject({ method: 'card', amount: 1000 })
  await expect.poll(async () => (await dbRow('jobs', team.orgId, jobId))?.data.status).toBe('paid')
  expect(await dbPaidThisMonth(team.orgId)).toBe(before + 1000)
})

test('card needs a connection; cash records offline and syncs later', async ({ page, context, team }) => {
  const { invoiceId } = await invoiced(page, 500)
  await page.getByRole('button', { name: /Record payment ·/ }).click()
  await context.setOffline(true)
  await page.getByRole('radio', { name: 'Card' }).click()
  await expect(page.getByText('Card payments need a connection')).toBeVisible()
  const record = page.getByRole('button', { name: /^Record \$/ })
  await expect(record).toBeDisabled()
  await page.getByRole('radio', { name: 'Cash' }).click()
  await expect(record).toBeEnabled()
  await record.click()
  await expect(page.getByTestId('invoice-status')).toHaveText('Paid') // saved locally right away
  expect((await dbRow('invoices', team.orgId, invoiceId))?.data.status).not.toBe('paid')
  await context.setOffline(false)
  await expect.poll(async () => (await dbRow('invoices', team.orgId, invoiceId))?.data.status, { timeout: 20_000 }).toBe('paid')
  expect((await dbRow('invoices', team.orgId, invoiceId))!.data.payment).toMatchObject({ method: 'cash', amount: 500 })
})
