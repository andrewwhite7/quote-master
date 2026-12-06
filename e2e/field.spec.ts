// Field foundations: equipment history, offline photos, role permissions.
import { test, expect, admin, newQuote, dbQuote, signIn, createUser, confirmClosedDay } from './fixtures'

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const rand = () => Math.random().toString(36).slice(2, 8)

async function directJob(page: import('@playwright/test').Page, name: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Broken spring; door off track.')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('High-Cycle Springs - Pair')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('1149')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

test('equipment on the customer flows onto a job and its invoice', async ({ page, context, team }) => {
  const qid = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Equipment Person')
  await page.getByPlaceholder('123 Main St, Garland').fill('12 Oak Ln, Garland')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeVisible()
  const customerId = `c_${qid}`

  await page.goto(`/customers/${customerId}`)
  await page.getByRole('link', { name: '+ Add' }).click()
  await expect(page).toHaveURL(new RegExp(`/equipment/new\\?customer=${customerId}`))
  await page.getByLabel('Brand').fill('Clopay')
  await page.getByLabel('Model').fill('Coachman')
  await page.getByLabel('Door size').fill('16x7')
  await page.getByLabel('Wire size').fill('.225')
  await page.getByLabel('Cycle life').fill('25,000')
  await page.getByLabel('Installed').fill('12/01/2025')
  await page.getByLabel('Installed').blur()
  await expect(page.getByLabel('Installed')).toHaveValue('2025-12-01')
  await page.getByLabel('Tier / coverage').fill('Lifetime spring')
  await page.getByLabel('Parts (months)').fill('120')
  await page.getByRole('button', { name: 'Add equipment' }).click()
  await expect(page).toHaveURL(`/customers/${customerId}`)
  await expect(page.getByText('Door · Clopay Coachman')).toBeVisible()
  await expect(page.getByText('16x7 · .225')).toBeVisible()
  const equipmentHref = await page.locator('.list-row', { hasText: 'Door · Clopay Coachman' }).getAttribute('href')
  const equipmentId = equipmentHref!.split('/').pop()!

  // A new quote for a customer with one door selects it automatically.
  await page.getByRole('button', { name: '+ New quote for Equipment Person' }).click()
  await page.getByRole('button', { name: /Spring Replacement/ }).click()
  await page.getByRole('button', { name: 'Create quote' }).click()
  await expect(page).toHaveURL(/\/q\/.+/)
  const equipmentQuoteId = page.url().split('/q/')[1]!
  // Tap, don't type: the customer's equipment is offered as chips, and the one door is picked.
  const equipment = page.getByRole('radiogroup', { name: 'Equipment' })
  await expect(equipment.getByRole('radio', { checked: true })).toHaveText('Door · Clopay Coachman 16x7')
  await expect.poll(async () => (await dbQuote(team.orgId, equipmentQuoteId))?.data.equipmentId).toBe(equipmentId)

  // The quote offers that equipment; the job and invoice inherit it.
  await page.getByRole('button', { name: 'Mark approved', exact: true }).click()
  await page.getByRole('radio', { name: /High-Cycle/ }).click()
  await page.getByRole('button', { name: /^Mark approved · \$/ }).click()
  await page.getByRole('link', { name: /View job/ }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  await expect(page.getByText('Equipment: Door · Clopay Coachman')).toBeVisible()
  const jobUrl = page.url()
  const jobId = jobUrl.split('/jobs/')[1]!

  // A job photo also surfaces on the customer and equipment records.
  await choosePhoto(page, { name: 'door.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('.photo-state.uploaded')).toBeVisible({ timeout: 25_000 })
  await page.goto(`/customers/${customerId}`)
  await expect(page.locator('.photo-card img')).toBeVisible()
  await page.goto(`/equipment/${equipmentId}`)
  await expect(page.locator('.photo-card img')).toBeVisible()

  await page.goto(jobUrl)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!
  await expect(page.getByText(/Equipment: Door · Clopay Coachman/)).toBeVisible()

  // The equipment record is a complete work-history view, not just photos.
  await page.goto(`/equipment/${equipmentId}`)
  await expect(page.locator(`a[href="/q/${equipmentQuoteId}"]`)).toBeVisible()
  await expect(page.locator(`a[href="/jobs/${jobId}"]`)).toBeVisible()
  await expect(page.locator(`a[href="/invoices/${invoiceId}"]`)).toBeVisible()

  // The same equipment work history remains available with no signal.
  await page.evaluate(() => navigator.serviceWorker?.ready)
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator(`a[href="/q/${equipmentQuoteId}"]`)).toBeVisible()
  await expect(page.locator(`a[href="/jobs/${jobId}"]`)).toBeVisible()
  await expect(page.locator(`a[href="/invoices/${invoiceId}"]`)).toBeVisible()
  await expect(page.locator('.photo-card img')).toBeVisible()
  await context.setOffline(false)
})

// A tiny 2x2 PNG with a known byte signature: proves the original file is
// stored, not a recompressed thumbnail.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8Dwn4EIwDiqEAACqAABL2dWJwAAAABJRU5ErkJggg==', 'base64')

/** Pick a photo. WebKit does not fire change for a display:none file input. */
async function choosePhoto(page: import('@playwright/test').Page, file: { name: string, mimeType: string, buffer: Buffer }) {
  const input = page.locator('.photo-file-input')
  await input.evaluate((el: HTMLInputElement) => {
    el.hidden = false
    el.style.display = 'block'
  })
  await input.setInputFiles(file)
  const shown = page.locator('.photo-state, .photo-alert')
  if (!(await shown.first().waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false))) {
    await input.evaluate((el: HTMLInputElement) => el.dispatchEvent(new Event('change', { bubbles: true })))
  }
}

test('photos queue offline, survive a reload, then upload at full resolution', async ({ page, context, team }) => {
  const jobId = await directJob(page, `Photo Job ${rand()}`)
  // Make sure the offline app shell is controlling the page before cutting signal.
  await page.evaluate(() => navigator.serviceWorker?.ready)
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller)
  await context.setOffline(true)
  await choosePhoto(page, { name: 'door.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('.photo-state.queued')).toBeVisible()
  await page.reload()
  await expect(page.locator('.photo-state.queued')).toBeVisible() // IndexedDB, not memory
  await context.setOffline(false)
  await expect(page.locator('.photo-state.uploaded')).toBeVisible({ timeout: 25_000 })

  await expect.poll(async () => {
    const { data } = await admin.from('photos').select('data').eq('org_id', team.orgId).eq('job_id', jobId).eq('deleted', false)
    return data?.length ?? 0
  }, { timeout: 15_000 }).toBe(1)
  const { data: files } = await admin.storage.from('job-photos').list(`${team.orgId}/${jobId}`)
  expect(files).toHaveLength(1)
  const { data: blob } = await admin.storage.from('job-photos').download(`${team.orgId}/${jobId}/${files![0]!.name}`)
  const bytes = Buffer.from(await blob!.arrayBuffer())
  expect(bytes.equals(PNG)).toBe(true) // byte-for-byte original, no compression
})

test('first photo save reopens an IndexedDB connection that is closing', async ({ page }) => {
  await directJob(page, `Closing DB ${rand()}`)
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction
    let closeOnce = true
    IDBDatabase.prototype.transaction = function (...args: Parameters<IDBDatabase['transaction']>) {
      if (closeOnce && this.name === 'qm-photos' && args[1] === 'readwrite') {
        closeOnce = false
        this.close()
        throw new DOMException('The database connection is closing.', 'InvalidStateError')
      }
      return original.apply(this, args)
    }
  })
  await choosePhoto(page, { name: 'first.png', mimeType: 'image/png', buffer: PNG })
  await expect(page.locator('.photo-state.uploaded')).toBeVisible({ timeout: 25_000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('techs see their jobs and equipment but no revenue, and cannot read invoices', async ({ page, browser, team }, info) => {
  const quoteId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(`Tech Quote ${rand()}`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await admin.from('quotes').select('id').eq('org_id', team.orgId).eq('id', quoteId).maybeSingle()).data?.id).toBe(quoteId)
  const tech = await createUser(team, 'tech', `tech-ff-${info.workerIndex}`)
  const jobId = await directJob(page, `Tech Job ${rand()}`)
  // Give the job an invoice so there is revenue to protect.
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!
  await expect.poll(async () => (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).single()).data?.data.status).toBe('invoiced')

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await expect(tp).toHaveURL('/')
  await expect(tp.getByText('Paid this month')).toHaveCount(0)
  await expect(tp.getByText('Still owed')).toHaveCount(0)
  await tp.goto(`/q/${quoteId}`)
  await expect(tp.locator('.opt-ed .total').first()).toHaveText('$799')
  await tp.locator('.opt-ed .summary').first().click()
  await expect(tp.getByText(/GM|gross margin/i)).toHaveCount(0)
  await expect(tp.getByText('Cost', { exact: true })).toHaveCount(0)
  await tp.goto(`/jobs/${jobId}`)
  await expect(tp.getByTestId('job-status')).toBeVisible()
  await expect(tp.getByTestId('job-total')).toHaveCount(0)
  await expect(tp.getByRole('button', { name: /Record payment/ })).toHaveCount(0)
  await expect(tp.getByRole('link', { name: /Invoice INV-/ })).toHaveCount(0)
  await tp.goto(`/invoices/${invoiceId}`)
  await expect(tp.getByText('Invoice not found')).toBeVisible()

  // Data-level: raw cost/revenue-bearing rows are denied. Sanitized RPCs
  // still let a tech quote and update assigned field work without erasing
  // owner-only prices or costs.
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
  const { createClient } = await import('@supabase/supabase-js')
  const techClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { error: authErr } = await techClient.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  expect(authErr).toBeNull()
  expect((await techClient.from('invoices').select('id')).data).toEqual([])
  expect((await techClient.from('quotes').select('data')).data).toEqual([])
  expect((await techClient.from('jobs').select('data')).data).toEqual([])
  const accessToken = (await techClient.auth.getSession()).data.session!.access_token
  const linkAttempt = await tp.request.post('/api/invoices/link', { headers: { Authorization: `Bearer ${accessToken}` }, data: { orgId: team.orgId, invoiceId } })
  const emailAttempt = await tp.request.post('/api/invoices/email', { headers: { Authorization: `Bearer ${accessToken}` }, data: { orgId: team.orgId, invoiceId } })
  expect(linkAttempt.status()).toBe(403)
  expect(emailAttempt.status()).toBe(403)

  const safeQuotes = (await techClient.rpc('tech_quote_rows', { p_org_id: team.orgId, p_since: null })).data!
  const safeJobs = (await techClient.rpc('tech_job_rows', { p_org_id: team.orgId, p_since: null })).data!
  const safeQuote = safeQuotes.find((row: { id: string }) => row.id === quoteId)!
  const safeJob = safeJobs.find((row: { id: string }) => row.id === jobId)!
  expect(JSON.stringify(safeQuote.data)).not.toContain('"cost"')
  expect(safeQuote.data.options[0].items[0].price).toBeGreaterThan(0) // customer-facing quote price
  expect(JSON.stringify(safeJob.data)).not.toContain('"cost"')
  expect(safeJob.data.items.every((item: { price: number }) => item.price === 0)).toBe(true)
  expect(safeJob.data.invoiceId).toBeUndefined()

  safeQuote.data.note = 'Tech-safe quote edit'
  safeJob.data.description = 'Tech-safe job edit'
  expect((await techClient.rpc('tech_upsert_quote', { p_org_id: team.orgId, p_id: quoteId, p_number: safeQuote.number, p_data: safeQuote.data })).error).toBeNull()
  expect((await techClient.rpc('tech_upsert_job', { p_org_id: team.orgId, p_id: jobId, p_data: safeJob.data })).error).toBeNull()
  const ownerQuote = (await admin.from('quotes').select('data').eq('org_id', team.orgId).eq('id', quoteId).single()).data!.data
  const ownerJob = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).single()).data!.data
  expect(ownerQuote.note).toBe('Tech-safe quote edit')
  expect(JSON.stringify(ownerQuote)).toContain('"cost"')
  expect(ownerJob.description).toBe('Tech-safe job edit')
  expect(ownerJob.items[0].price).toBe(1149)
  await ctx.close()
})

test('downgrading an owner to Tech clears cached invoices before rendering', async ({ page, team }) => {
  await directJob(page, `Downgrade ${rand()}`)
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  const invoiceId = page.url().split('/invoices/')[1]!
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', invoiceId).maybeSingle()).data?.id).toBe(invoiceId)
  await expect(page.getByRole('heading', { name: /Invoice INV-/ })).toBeVisible()
  await page.evaluate(() => dispatchEvent(new Event('pagehide')))
  expect(await page.evaluate((orgId) => JSON.parse(localStorage.getItem(`qm.${orgId}.invoices`) || '[]').length, team.orgId)).toBeGreaterThan(0)

  await admin.from('members').update({ role: 'tech' }).eq('org_id', team.orgId).eq('user_id', team.owner.id)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByText('Invoice not found')).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => page.evaluate((orgId) => JSON.parse(localStorage.getItem(`qm.${orgId}.invoices`) || '[]').length, team.orgId)).toBe(0)
  await admin.from('members').update({ role: 'owner' }).eq('org_id', team.orgId).eq('user_id', team.owner.id)
})
