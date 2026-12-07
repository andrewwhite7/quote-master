// Customer links: send → customer views → customer signs → it comes back.
import { test, expect, admin, newQuote, dbQuote, pull, sendLink, customerPhone, signAndApprove } from './fixtures'

const linkRow = async (token: string) => (await admin.from('quote_links').select('*').eq('token', token).single()).data
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8Dwn4EIwDiqEAACqAABL2dWJwAAAABJRU5ErkJggg=='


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

