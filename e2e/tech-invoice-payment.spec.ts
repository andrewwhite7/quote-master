// Assigned tech opens the job invoice, records cash, and cannot change the total.
import { test, expect, admin, createUser, signIn, confirmClosedDay, userClient } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

test('an assigned tech opens the invoice, records cash, and a total change is refused', async ({ page, browser, team }, info) => {
  test.setTimeout(120_000)
  const name = `Tech Pay ${rand()}`
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Spring replacement')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('100')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.id).toBe(invoiceId)

  const tech = await createUser(team, 'tech', `tech-cash-w${info.workerIndex}`)
  await admin.from('members').update({ display_name: 'Tess Tech' }).eq('org_id', team.orgId).eq('user_id', tech.id)
  const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data
  await admin.from('jobs').update({ data: { ...row!.data, assigneeId: tech.id, assigneeName: 'Tess Tech', assigneeIds: [tech.id], assigneeNames: ['Tess Tech'] } }).eq('org_id', team.orgId).eq('id', jobId)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  const invoiceWrites: string[] = []
  tp.on('request', (req) => {
    const url = req.url()
    if (req.method() === 'GET' || req.method() === 'HEAD' || req.method() === 'OPTIONS') return
    if (url.includes('tech_record_invoice_payment') || url.includes('/rest/v1/invoices') || url.includes('/api/invoices/charge')) {
      invoiceWrites.push(`${req.method()} ${url}`)
    }
  })
  await signIn(tp, tech.email)
  await tp.goto(`/jobs/${jobId}`)
  await expect(async () => {
    await tp.reload()
    await expect(tp.getByTestId('job-linked-invoice')).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 25_000 })
  await tp.getByTestId('job-linked-invoice').click()
  await expect(tp).toHaveURL(new RegExp(`/invoices/${invoiceId}`))
  await expect(tp.getByTestId('invoice-total')).toContainText('100', { timeout: 20_000 })
  await expect(tp.getByText('Invoice not found')).toHaveCount(0)
  await expect(tp.getByRole('heading', { name: /Charge card/ })).toHaveCount(0)
  await expect(tp.getByTestId('invoice-status')).toContainText('Unpaid')
  await expect(tp.getByTestId('paid-banner')).toHaveCount(0)
  await expect(tp.getByText('Paid in full')).toHaveCount(0)
  await expect(tp.getByText('1 change needs attention')).toHaveCount(0)
  await expect(tp.getByText(/no permission/i)).toHaveCount(0)
  expect(invoiceWrites, 'opening the invoice must not upload it or start a charge').toEqual([])

  await tp.getByRole('button', { name: 'Record payment' }).click()
  await tp.getByRole('radio', { name: 'Cash' }).click()
  await tp.getByLabel('Amount').fill('40')
  await tp.getByRole('button', { name: /Record \$40/ }).click()
  await expect(tp.getByTestId('balance')).toContainText('$60 still due')
  await expect(tp.getByTestId('invoice-status')).toContainText('Part paid')
  await expect(tp.getByTestId('paid-banner')).toHaveCount(0)
  await expect(tp.getByText('Paid in full')).toHaveCount(0)
  await expect.poll(async () => {
    const data = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.data
    return { total: data?.total, paid: data?.payments?.length ?? 0, status: data?.status }
  }, { timeout: 20_000 }).toEqual({ total: 100, paid: 1, status: 'partial' })

  const { db } = await userClient(tech.email)
  const leaked = await db.from('invoices').select('id, data').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(leaked.data ?? []).toEqual([])
  const visible = await db.rpc('tech_invoice_rows', { p_org_id: team.orgId, p_since: null })
  expect(visible.error).toBeNull()
  const techInv = (visible.data as Array<{ id: string, data: unknown }>).find((r) => r.id === invoiceId)
  expect(techInv, 'the assigned tech can read the sanitized invoice').toBeTruthy()
  expect(JSON.stringify(techInv!.data)).not.toMatch(/"cost"/)
  const current = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()).data!.data
  await db.from('invoices').update({ data: { ...current, total: 1 } }).eq('org_id', team.orgId).eq('id', invoiceId)

  await tp.reload()
  await expect(tp.getByTestId('invoice-total')).toContainText('100')
  await expect(tp.getByTestId('balance')).toContainText('$60 still due')
  await expect(tp.getByTestId('paid-banner')).toHaveCount(0)
  await expect(tp.getByText('Paid in full')).toHaveCount(0)
  const after = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()).data!.data
  expect(after.total).toBe(100)
  expect(after.payments).toHaveLength(1)

  await tp.getByRole('button', { name: 'Record payment' }).click()
  await tp.getByRole('radio', { name: 'Cash' }).click()
  await tp.getByLabel('Amount').fill('60')
  await tp.getByRole('button', { name: /Record \$60/ }).click()
  await expect(tp.getByTestId('paid-banner')).toContainText('Paid in full')
  await expect(tp.getByTestId('invoice-status')).toContainText('Paid')
  await expect(tp.getByTestId('invoice-status')).not.toContainText('Part paid')
  await expect.poll(async () => (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.data?.status, { timeout: 20_000 }).toBe('paid')
  await tp.reload()
  await expect(tp.getByTestId('paid-banner')).toContainText('Paid in full')
  await ctx.close()
})
