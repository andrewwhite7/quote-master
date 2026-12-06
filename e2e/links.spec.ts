// Customer links: send → customer views → customer signs → it comes back.
import { test, expect, admin, newQuote, dbQuote, pull, sendLink, customerPhone, signAndApprove } from './fixtures'

const linkRow = async (token: string) => (await admin.from('quote_links').select('*').eq('token', token).single()).data
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8Dwn4EIwDiqEAACqAABL2dWJwAAAABJRU5ErkJggg=='

test('send a link → customer views it → you see "Viewed"', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Viewer Person')
  await page.getByPlaceholder('469-555-0100').fill('469-555-0188')
  const url = await sendLink(page)
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{20,}$/)
  const token = url.split('/s/')[1]!

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Viewer Person')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.view_count).toBe(1)

  // Opening again right away doesn't double count; you opening it doesn't count.
  await customer.reload()
  await expect(customer.getByText('Prepared for Viewer Person')).toBeVisible()
  await page.goto(url)
  await expect(page.getByText('Prepared for Viewer Person')).toBeVisible()
  await page.waitForTimeout(1000)
  expect((await linkRow(token)).view_count).toBe(1)

  // Back in the app.
  await page.goto(`/q/${id}`)
  await expect(async () => {
    await pull(page)
    await expect(page.getByText(/Viewed\s*1×/)).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })
  await page.goto('/quotes')
  await expect(page.locator('.qline', { hasText: 'Viewer Person' }).getByText(/Viewed 1×/)).toBeVisible()
})

test('what the customer receives has no costs and no phone/email', async ({ page, request }) => {
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Private Person')
  await page.getByPlaceholder('469-555-0100').fill('469-555-0177')
  await page.getByPlaceholder('jane@email.com').fill('private@example.com')
  const url = await sendLink(page)
  const res = await request.get(`/api/public/q/${url.split('/s/')[1]}?preview=1`)
  const text = await res.text()
  expect(res.ok()).toBe(true)
  expect(text).toContain('Private Person')
  expect(text).not.toMatch(/"cost"/)
  expect(text).not.toContain('469-555-0177')
  expect(text).not.toContain('private@example.com')
})

test('customer approves and signs from the link; it comes back to the app with a full record', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Link Signer')
  const url = await sendLink(page)
  const token = url.split('/s/')[1]!

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Link Signer')).toBeVisible()

  const row = await dbQuote(team.orgId, id)
  expect(row.status).toBe('approved')
  const { data: autoJobs } = await admin.from('jobs').select('id,data').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(autoJobs).toHaveLength(1)
  expect(autoJobs![0]!.data).toMatchObject({ scheduledDate: '', assigneeId: '', quoteId: id })
  const { data: autoInvoices } = await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(autoInvoices).toEqual([])
  const a = row.data.approval
  expect(a).toMatchObject({ via: 'link', signedName: 'Link Signer', hash: (await linkRow(token)).snapshot_hash })
  expect(a.signature).toMatch(/^data:image\/png;base64,/)
  expect(a.consent).toMatch(/sign electronically/)
  expect(a.total).toBeGreaterThan(0)
  const { data: ev } = await admin.from('quote_events').select('type, ip, user_agent, detail').eq('token', token).eq('type', 'approved')
  expect(ev).toHaveLength(1)
  expect(ev![0]!.user_agent).toBeTruthy()

  // The tech's app shows it.
  await page.goto(`/q/${id}`)
  await expect(async () => {
    await pull(page)
    await expect(page.getByText('signed from their link')).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })

  // Can't approve twice.
  await customer.reload()
  await expect(customer.getByText('Approved by Link Signer')).toBeVisible()
  const again = await customer.request.post(`/api/public/q/${token}/approve`, { data: { optionId: a.optionId, addOnIds: [], signedName: 'Someone Else', signature: a.signature, consent: true, hash: a.hash } })
  expect(again.status()).toBe(409)
})

test('concurrent signatures save one approval, one event, and one job', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Concurrent Signer')
  const url = await sendLink(page)
  const token = url.split('/s/')[1]!
  const preview = await (await page.request.get(`/api/public/q/${token}?preview=1`)).json() as { hash: string, quote: { o: Array<{ id: string }> } }
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  const payload = (signedName: string) => ({
    optionId: preview.quote.o[0]!.id, addOnIds: [], signedName, signature: SIGNATURE, consent: true, hash: preview.hash,
  })
  const responses = await Promise.all([
    customer.request.post(`/api/public/q/${token}/approve`, { data: payload('First Signer') }),
    customer.request.post(`/api/public/q/${token}/approve`, { data: payload('Second Signer') }),
  ])
  expect(responses.map((response) => response.status()).sort()).toEqual([200, 409])
  const quote = await dbQuote(team.orgId, id)
  expect(['First Signer', 'Second Signer']).toContain(quote.data.approval.signedName)
  const { data: events } = await admin.from('quote_events').select('id').eq('org_id', team.orgId).eq('quote_id', id).eq('type', 'approved')
  const { data: jobs } = await admin.from('jobs').select('id').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(events).toHaveLength(1)
  expect(jobs).toHaveLength(1)
  await customer.context().close()
})

test('a signature always makes the quote Approved and creates one unscheduled job, even from Draft', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Draft Signer')
  const url = await sendLink(page)
  await page.getByRole('button', { name: 'More' }).click()
  await expect(page.getByRole('link', { name: 'Create job' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Done' }).click()
  await page.context().setOffline(true) // keep the owner tab from immediately restoring Sent
  const row = await dbQuote(team.orgId, id)
  await admin.from('quotes').update({ data: { ...row.data, status: 'draft' } }).eq('org_id', team.orgId).eq('id', id)
  expect((await dbQuote(team.orgId, id))!.status).toBe('draft')
  // A cancelled canonical job must be revived, not block the approval job.
  await admin.from('jobs').insert({ org_id: team.orgId, id: `j_${id}`, data: {
    id: `j_${id}`, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: 'cancelled',
    customer: row.data.customer, customerId: row.data.customerId, serviceAddress: row.data.customer.address,
    description: 'Cancelled before approval', items: [], scheduledDate: '2026-12-20', arrivalWindow: '8–10 AM',
    assigneeId: team.owner.id, assigneeName: 'Owner', quoteId: id,
  } })

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Draft Signer')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('approved')
  const approvedRow = await dbQuote(team.orgId, id)
  await admin.from('quotes').update({ data: { ...approvedRow.data, status: 'draft' } }).eq('org_id', team.orgId).eq('id', id)
  expect((await dbQuote(team.orgId, id))!.status).toBe('approved') // database invariant
  const { data: jobs } = await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(jobs).toHaveLength(1)
  expect(jobs![0]!.data).toMatchObject({ status: 'scheduled', scheduledDate: '', assigneeId: '', quoteId: id })
})

test('a device that hadn’t seen the approval can’t erase it by saving its copy', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Race Signer')
  const url = await sendLink(page)

  await page.context().setOffline(true) // this device won't hear about the approval
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Race Signer')).toBeVisible()

  await page.getByRole('textbox', { name: 'Note to customer' }).fill('Edited before hearing about the approval')
  await page.context().setOffline(false)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('Edited before hearing about the approval')
  // The app shows the approval right after that upload, not a minute later.
  await expect(page.getByText('signed from their link')).toBeVisible({ timeout: 8000 })
  const row = await dbQuote(team.orgId, id)
  expect(row.data.approval?.signedName).toBe('Race Signer')
  expect(row.status).toBe('approved')
})

test('editing a sent quote blocks the stale customer link until it is re-sent', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Changed Mind')
  const url = await sendLink(page)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Changed Mind')).toBeVisible()

  await page.getByRole('textbox', { name: 'Note to customer' }).fill('New price after a second look')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('New price after a second look')
  const forged = await dbQuote(team.orgId, id)
  await admin.from('quotes').update({ data: { ...forged.data, updatedAt: forged.data.lastSentAt } }).eq('org_id', team.orgId).eq('id', id)
  await expect(page.getByText('The customer link has an older version.')).toBeVisible()
  await customer.reload()
  await expect(customer.getByText('This quote was updated.')).toBeVisible()
  await expect(customer.getByRole('button', { name: /Approve/ })).toHaveCount(0)

  expect(await sendLink(page)).toBe(url) // same link, refreshed version
  await expect(page.getByText('The customer link has an older version.')).toHaveCount(0)
  await customer.reload()
  await expect(customer.getByText('New price after a second look')).toBeVisible()
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Changed Mind')).toBeVisible()
})

test('server rejects an empty option snapshot even if the editor is bypassed', async ({ page, team }) => {
  const id = await newQuote(page)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.id).toBe(id)
  const { data: authLink } = await admin.auth.admin.generateLink({ type: 'magiclink', email: team.owner.email })
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  await client.auth.verifyOtp({ token_hash: authLink.properties.hashed_token, type: 'magiclink' })
  const token = (await client.auth.getSession()).data.session!.access_token
  const response = await page.request.post('/api/links', { headers: { Authorization: `Bearer ${token}` }, data: {
    orgId: team.orgId,
    quoteId: id,
    snapshot: { v: 1, n: 1, d: new Date().toISOString(), o: [{ id: 'bad', tier: '', name: 'Untitled', items: [] }], a: [], b: { validDays: 30 } },
  } })
  expect(response.status()).toBe(400)
  expect((await response.json()).statusMessage).toMatch(/line item/i)
})

test('bad or unknown links show a clear message', async ({ page }) => {
  await page.goto('/s/not-a-real-token-1234567')
  await expect(page.getByText('We couldn’t find this quote')).toBeVisible()
})

test('customer can decline, and a declined link cannot be approved afterward', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Decline Person')
  const url = await sendLink(page)
  const token = url.split('/s/')[1]!
  const preview = await (await page.request.get(`/api/public/q/${token}?preview=1`)).json() as { hash: string, quote: { o: Array<{ id: string }> } }
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await customer.getByRole('button', { name: 'Decline' }).click()
  await expect(customer.getByRole('alertdialog', { name: 'Decline this quote?' })).toBeVisible()
  await customer.getByRole('button', { name: 'Decline quote' }).click()
  await expect(customer.getByText('This quote was declined.')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('declined')

  const response = await customer.request.post(`/api/public/q/${token}/approve`, { data: {
    optionId: preview.quote.o[0]!.id, addOnIds: [], signedName: 'Decline Person',
    signature: 'data:image/png;base64,AAAA', consent: true, hash: preview.hash,
  } })
  expect(response.status()).toBe(409)
  expect((await response.json()).statusMessage).toMatch(/declined/i)
})

test('Send shows the exact customer link, and it opens signed out', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Shown Link')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('sent')
  const url = await page.getByTestId('customer-link').innerText()
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{16,40}$/)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Shown Link')).toBeVisible()
  // A hand-made /view/<id> address isn't a link the app sends: friendly message, not a 404.
  await customer.goto('/view/mx69k4zfaxhzhh')
  await expect(customer.getByRole('heading', { name: 'This quote link didn\u2019t open'.replace('\u2019', "'") })).toBeVisible()
  void team
})
