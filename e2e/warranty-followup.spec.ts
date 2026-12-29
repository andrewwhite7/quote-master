// #556: an option's free-text warranty covers mapped parts, and a voided
// warranty whose job was deleted shows Voided on each part. Dev project only.
import { test, expect, admin, newQuote, dbQuote } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

const jobsFor = async (orgId: string, quoteId: string) =>
  (await admin.from('jobs').select('id, data, deleted').eq('org_id', orgId).eq('deleted', false)).data!
    .filter((j) => j.data.quoteId === quoteId)

test('an option free-text warranty covers a custom cable line', async ({ page, team }) => {
  const name = `Warranty Text ${rand()}`
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill('469-555-0166')
  await page.getByRole('button', { name: 'Add option' }).click()
  await page.getByRole('button', { name: '+ Blank option' }).click()
  const opt = page.locator('.opt-ed').last()
  if (!(await opt.getByPlaceholder('e.g. Protect').isVisible())) await opt.locator('.summary').click()
  await opt.getByPlaceholder('e.g. Protect').fill('Cable refresh')
  const warranty = opt.getByRole('group', { name: 'Warranty' })
  if (await warranty.getByRole('button', { name: 'Custom…' }).isVisible()) {
    await warranty.getByRole('button', { name: 'Custom…' }).click()
  }
  await opt.getByPlaceholder('e.g. 5-year spring warranty').fill('1-year parts & labor')
  await opt.getByRole('button', { name: 'Add line item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await opt.getByRole('textbox', { name: 'Item name' }).last().fill('Lift Cables (Pair)')
  await opt.getByLabel('Price').last().fill('90')
  await opt.getByPlaceholder('e.g. Protect').fill('Cable refresh')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.customer_name).toBe(name)

  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.status).toBe('sent')
  await page.getByRole('button', { name: 'Mark approved', exact: true }).click()
  const sheet = page.getByRole('alertdialog', { name: /Mark quote #\d+ approved/ })
  await sheet.getByRole('radio', { name: /Cable refresh/ }).click()
  await sheet.getByRole('button', { name: /Mark approved/ }).click()
  await expect(page.getByRole('link', { name: /View job/ })).toBeVisible()
  await expect.poll(async () => (await jobsFor(team.orgId, qid)).length, { timeout: 20_000 }).toBe(1)
  const [job] = await jobsFor(team.orgId, qid)
  await page.getByRole('link', { name: /View job/ }).click()
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)

  const wid = `w_${job!.id}`
  await expect.poll(async () => {
    const rec = (await admin.from('warranties').select('data').eq('org_id', team.orgId).eq('id', wid).maybeSingle()).data
    return rec?.data.components?.find((c: { category: string }) => c.category === 'cables')
  }).toMatchObject({ category: 'cables', coverage: 'covered', termMonths: 12 })
})

test('a voided warranty whose job was deleted shows Voided on its parts', async ({ page, team }) => {
  const name = `Warranty Void ${rand()}`
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill('469-555-0155')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.customer_name).toBe(name)
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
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
  await expect.poll(async () => (await admin.from('warranties').select('id').eq('org_id', team.orgId).eq('id', wid).maybeSingle()).data?.id).toBe(wid)

  await page.goto(`/warranties/${wid}`)
  await page.getByText('Void this warranty').click()
  await page.getByPlaceholder('e.g. Sale unwound and refunded').fill('Job deleted after cleanup')
  await page.getByRole('button', { name: 'Void warranty' }).click()
  await expect.poll(async () => (await admin.from('warranties').select('data').eq('org_id', team.orgId).eq('id', wid).maybeSingle()).data?.data.voidedAt).toBeTruthy()

  await page.goto(`/jobs/${job!.id}`)
  await page.getByRole('button', { name: 'More' }).click()
  await page.getByRole('button', { name: /Delete job/ }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Delete job/ }).click()
  await expect.poll(async () => (await admin.from('jobs').select('deleted').eq('org_id', team.orgId).eq('id', job!.id).maybeSingle()).data?.deleted).toBe(true)

  await page.goto(`/warranties/${wid}`)
  await expect(page.getByText('This warranty was voided')).toBeVisible()
  await expect(page.getByText('The coverage still stands unless you void it.')).toHaveCount(0)
  await expect(page.locator('.list-row', { hasText: /Spring/ }).getByText('Voided')).toBeVisible()
  await expect(page.locator('.list-row', { hasText: /Spring/ }).getByText('Covered')).toHaveCount(0)
})
