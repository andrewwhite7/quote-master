import { test, expect, admin, newQuote, dbQuote, swipeLeft, serverCustomer } from './fixtures'

const customers = async (orgId: string) =>
  (await admin.from('customers').select('id, data, deleted').eq('org_id', orgId)).data ?? []
const live = async (orgId: string) => (await customers(orgId)).filter((c) => !c.deleted)
const unique = (s: string) => `${s} ${Math.random().toString(36).slice(2, 7)}`

test('typing a new customer on a quote saves and links them', async ({ page, team }) => {
  const name = unique('Casey')
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill('469-555-0101')
  await page.getByPlaceholder('123 Main St, Garland').fill('9 Elm St, Garland')
  await expect(page.getByText('saves to Customers when you leave this quote')).toBeVisible()
  // Nothing saved mid-typing (no "Ca" customer).
  expect((await live(team.orgId)).some((c) => c.data.name.startsWith('Casey'))).toBe(false)
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect.poll(async () => (await live(team.orgId)).find((c) => c.data.name === name)?.data.phone).toBe('469-555-0101')
  const saved = (await live(team.orgId)).find((c) => c.data.name === name)!
  expect(saved.data.address).toBe('9 Elm St, Garland')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBe(saved.id)
  await page.goto(`/q/${id}`)
  await expect(page.getByText('Saved customer', { exact: true })).toBeVisible()
})

test('backgrounding the app mid-quote saves the customer too', async ({ page, team }) => {
  const name = unique('Background')
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(async () => (await live(team.orgId)).some((c) => c.data.name === name)).toBe(true)
})

test('saved customers are suggested while typing and fill the quote', async ({ page, team }) => {
  const name = unique('Suggest')
  await serverCustomer(page, team.orgId, { name, phone: '214-555-0111', email: '', address: '5 Oak Ct' })
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name.slice(0, 9))
  await page.locator('.suggest-row', { hasText: name }).click()
  await expect(page.getByPlaceholder('469-555-0100')).toHaveValue('214-555-0111')
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue('5 Oak Ct')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBe(`t-${name}`)
})

test('same phone number links the existing customer instead of making a duplicate', async ({ page, team }) => {
  const name = unique('Dupe')
  await serverCustomer(page, team.orgId, { name, phone: '972-555-0123', email: '', address: '' })
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name.toLowerCase())
  await page.getByPlaceholder('469-555-0100').fill('(972) 555-0123')
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBe(`t-${name}`)
  const matches = (await live(team.orgId)).filter((c) => c.data.name.toLowerCase() === name.toLowerCase())
  expect(matches).toHaveLength(1)
  expect(matches[0]!.data.name).toBe(name) // saved spelling kept
})

test('Choose saved customer picker', async ({ page, team }) => {
  const name = unique('Picker')
  await serverCustomer(page, team.orgId, { name, phone: '', email: 'p@example.com', address: '1 Pick Ln' })
  const id = await newQuote(page)
  await page.getByRole('button', { name: 'Choose saved' }).click()
  await page.locator('.sheet').getByPlaceholder('Search name, phone, address').fill(name)
  const picked = page.locator('.sheet .list-row', { hasText: name })
  // The row ends with a chevron icon, not a "›" character.
  await expect(picked.locator('.iconify')).toBeVisible()
  await expect(picked).not.toContainText('›')
  await picked.click()
  await expect(page.getByPlaceholder('jane@email.com')).toHaveValue('p@example.com')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.address).toBe('1 Pick Ln')
})

test('customer page: their quotes, edits flow to drafts, new quote is pre-filled', async ({ page, team }) => {
  const name = unique('Page')
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill('469-555-0144')
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBeTruthy()
  const cid = (await dbQuote(team.orgId, id))!.data.customerId

  await page.goto('/customers')
  await page.locator('.cline', { hasText: name }).click()
  await expect(page).toHaveURL(`/customers/${cid}`)
  await expect(page.locator(`a[href="/q/${id}"]`)).toBeVisible()

  await page.getByPlaceholder('469-555-0100').fill('469-555-0199')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.phone).toBe('469-555-0199')

  await page.getByRole('button', { name: `+ New quote for ${name}` }).click()
  await page.locator('.sheet .list-row').first().click()
  await page.getByRole('button', { name: 'Create quote' }).click()
  await expect(page).toHaveURL(/\/q\/.+/)
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue(name)
})

test('+ Customer: leaving it blank leaves nothing; filling it in saves', async ({ page, team }) => {
  const before = (await live(team.orgId)).length
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await expect(page).toHaveURL(/\/customers\/.+/)
  await page.getByRole('link', { name: '‹ Customers' }).click()
  await expect(page).toHaveURL('/customers')
  await page.waitForTimeout(2500) // give a stray blank record time to upload (it shouldn't)
  expect((await live(team.orgId)).length).toBe(before)

  const name = unique('Manual')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await expect.poll(async () => (await live(team.orgId)).some((c) => c.data.name === name)).toBe(true)
})

test('swipe deletes a customer; their quotes keep the details', async ({ page, team }) => {
  const name = unique('Gone')
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBeTruthy()
  await page.goto('/customers')
  await swipeLeft(page, page.locator('.cline', { hasText: name }), 0.8)
  await expect(page.getByRole('alertdialog', { name: `Delete ${name}?` })).toBeVisible()
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await expect(page.locator('.cline', { hasText: name })).toHaveCount(0)
  await expect.poll(async () => (await customers(team.orgId)).find((c) => c.data.name === name)?.deleted).toBe(true)
  expect((await dbQuote(team.orgId, id))?.data.customer.name).toBe(name)

  // Opening the kept quote must not recreate the intentionally deleted customer.
  await page.goto(`/q/${id}`)
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await page.waitForTimeout(1800)
  expect((await live(team.orgId)).some((c) => c.data.name === name)).toBe(false)
})

test('deleting a customer keeps job details without a dead customer link', async ({ page, team }) => {
  const name = unique('Job Customer')
  const customerId = await serverCustomer(page, team.orgId, { name, phone: '214-555-0198', email: '', address: '8 Job Way' })
  await page.goto(`/jobs/new?customer=${customerId}`)
  await page.getByPlaceholder(/Broken spring/).fill('Historical job')
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!

  await page.goto(`/customers/${customerId}`)
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await expect(page.getByRole('alertdialog', { name: `Delete ${name}?` })).toBeVisible()
  await page.getByRole('button', { name: 'Delete customer' }).last().click()
  await page.goto(`/jobs/${jobId}`)
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Customer' })).toHaveCount(0)
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).single()).data?.data.customerId).toBeUndefined()
})

test('quotes from before Customers existed get a saved customer', async ({ page, team }) => {
  const qid = `legacy-${Date.now()}`
  await admin.from('quotes').insert({ org_id: team.orgId, id: qid, data: { id: qid, status: 'sent', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), customer: { name: 'Old Quote Person', phone: '214-555-0303', email: '', address: '1 Old Rd' }, title: 'Spring Replacement', note: '', options: [], addOns: [], showItems: true } })
  await page.goto('/customers')
  await expect.poll(async () => (await customers(team.orgId)).find((c) => c.id === `c_${qid}`)?.data.name, { timeout: 15_000 }).toBe('Old Quote Person')
})
