// #103: server-side checks for the tech role against the real database and its
// real policies and routes. Nothing here is mocked: RLS, the tech_* functions,
// storage policies and the Nitro routes are all the ones the app ships.
import { test, expect, admin, createUser, userClient } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

async function clientFor(email: string) {
  const { db, token } = await userClient(email)
  return { client: db, token }
}

test('a tech cannot read an invoice that is not on their job, and the invoice link and email routes answer 403', async ({ page, team }, info) => {
  const invoiceId = `inv-${rand()}`
  const { error } = await admin.from('invoices').insert({ org_id: team.orgId, id: invoiceId, number: 9001, deleted: false, data: { id: invoiceId, status: 'sent', jobId: 'j-none', total: 100, customer: { name: 'Server Check', email: 'customer@example.com' }, items: [{ id: 'li-1', name: 'Service call', qty: 1, price: 100 }] } })
  expect(error).toBeNull()
  const tech = await createUser(team, 'tech', `tech-inv-${info.workerIndex}-${rand()}`)
  const { client, token } = await clientFor(tech.email)

  // RLS: the tech's own select returns no rows (not an error, no leak).
  const read = await client.from('invoices').select('id, data').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(read.error).toBeNull()
  expect(read.data).toEqual([])
  // The office sees it, so the empty answer is the policy, not a missing row.
  expect((await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', invoiceId)).data).toHaveLength(1)

  for (const route of ['/api/invoices/link', '/api/invoices/email']) {
    const res = await page.request.post(route, { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId, invoiceId } })
    expect(res.status(), route).toBe(403)
  }
  // No pay link was made by the refused call.
  const after = await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()
  expect(JSON.stringify(after.data!.data)).not.toMatch(/payToken|pay_token/)
})

test('an assigned tech can read that job invoice, record a payment, and cannot change the total', async ({ team }, info) => {
  const tech = await createUser(team, 'tech', `tech-pay-${info.workerIndex}-${rand()}`)
  const jobId = `job-${rand()}`
  const invoiceId = `inv-${rand()}`
  const job = await admin.from('jobs').insert({
    org_id: team.orgId, id: jobId, deleted: false,
    data: { id: jobId, status: 'invoiced', invoiceId, assigneeId: tech.id, assigneeIds: [tech.id], customer: { name: 'Pay Check' }, items: [{ id: 'li-1', name: 'Service call', qty: 1, price: 100 }] },
  })
  expect(job.error).toBeNull()
  const inv = await admin.from('invoices').insert({
    org_id: team.orgId, id: invoiceId, number: 9003, deleted: false,
    data: { id: invoiceId, jobId, status: 'unpaid', total: 100, customer: { name: 'Pay Check' }, items: [{ id: 'li-1', name: 'Service call', qty: 1, price: 100, cost: 37.5 }], payments: [], updatedAt: '2027-01-01T12:00:00.000Z' },
  })
  expect(inv.error).toBeNull()
  const { client } = await clientFor(tech.email)

  const raw = await client.from('invoices').select('id, data').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(raw.error).toBeNull()
  expect(raw.data).toEqual([])

  const read = await client.rpc('tech_invoice_rows', { p_org_id: team.orgId, p_since: null })
  expect(read.error).toBeNull()
  const row = (read.data as Array<{ id: string, data: { total: number, items: Array<{ cost?: number, price: number }> } }>).find((r) => r.id === invoiceId)
  expect(row, 'the assigned tech can read the job invoice').toBeTruthy()
  expect(row!.data.total).toBe(100)
  expect(JSON.stringify(row!.data)).not.toMatch(/"cost"/)
  expect(row!.data.items[0]!.price).toBe(100)

  const refused = await client.from('invoices').update({ data: { ...row!.data, total: 1 } }).eq('org_id', team.orgId).eq('id', invoiceId)
  const unchanged = await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()
  expect(unchanged.data!.data.total).toBe(100)
  expect(refused.data ?? []).toEqual([])

  const paid = await client.rpc('tech_record_invoice_payment', {
    p_org_id: team.orgId,
    p_id: invoiceId,
    p_data: {
      ...row!.data,
      payments: [{ id: 'p-tech', method: 'cash', amount: 40, at: '2027-01-01T13:00:00.000Z', by: tech.id }],
      status: 'partial',
      updatedAt: '2027-01-01T13:00:00.000Z',
    },
    p_rev: null,
  })
  expect(paid.error).toBeNull()
  expect(JSON.stringify(paid.data)).not.toMatch(/"cost"/)
  const after = await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()
  expect(after.data!.data.total).toBe(100)
  expect(after.data!.data.payments).toHaveLength(1)
  expect(after.data!.data.status).toBe('partial')
  expect(after.data!.data.items[0].cost).toBe(37.5)
})

test('a tech cannot read invoice item cost, and the owner still can', async ({ team }, info) => {
  const tech = await createUser(team, 'tech', `tech-cost-inv-${info.workerIndex}-${rand()}`)
  const jobId = `job-${rand()}`
  const invoiceId = `inv-${rand()}`
  expect((await admin.from('jobs').insert({
    org_id: team.orgId, id: jobId, deleted: false,
    data: { id: jobId, status: 'invoiced', invoiceId, assigneeId: tech.id, assigneeIds: [tech.id], customer: { name: 'Cost Check' }, items: [{ id: 'li-1', name: 'Spring', qty: 1, price: 180, cost: 42.5 }] },
  })).error).toBeNull()
  expect((await admin.from('invoices').insert({
    org_id: team.orgId, id: invoiceId, number: 9004, deleted: false,
    data: { id: invoiceId, jobId, status: 'unpaid', total: 180, customer: { name: 'Cost Check' }, items: [{ id: 'li-1', name: 'Spring', qty: 1, price: 180, cost: 42.5 }], payments: [] },
  })).error).toBeNull()

  const { client } = await clientFor(tech.email)
  const raw = await client.from('invoices').select('id, data').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(raw.data ?? []).toEqual([])
  const costQuery = await client.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(JSON.stringify(costQuery.data ?? [])).not.toMatch(/42\.5|"cost"/)

  const rows = await client.rpc('tech_invoice_rows', { p_org_id: team.orgId, p_since: null })
  expect(rows.error).toBeNull()
  const mine = (rows.data as Array<{ id: string, data: unknown }>).find((r) => r.id === invoiceId)
  expect(mine, 'the tech can see the sanitized invoice').toBeTruthy()
  expect(JSON.stringify(mine!.data)).not.toMatch(/"cost"/)
  expect(JSON.stringify(mine!.data)).toContain('"price":180')

  const { client: owner } = await clientFor(team.owner.email)
  const ownerRead = await owner.from('invoices').select('data').eq('org_id', team.orgId).eq('id', invoiceId).single()
  expect(ownerRead.error).toBeNull()
  expect(ownerRead.data!.data.items[0].cost).toBe(42.5)

  // No invoice_items table: cost is inside invoices.data. A tech JWT must not
  // recover it through the table, the sanitized RPC, or a nested cost filter.
  const nested = await client.from('invoices').select('data->items').eq('org_id', team.orgId).eq('id', invoiceId)
  expect(nested.data ?? []).toEqual([])
  const filtered = await client.from('invoices').select('id').eq('org_id', team.orgId).contains('data', { items: [{ cost: 42.5 }] })
  expect(filtered.data ?? []).toEqual([])
  const jobs = await client.rpc('tech_job_rows', { p_org_id: team.orgId, p_since: null })
  expect(jobs.error).toBeNull()
  const seededJob = (jobs.data as Array<{ id: string, data: unknown }> | null)?.find((r) => r.id === jobId)
  expect(seededJob, 'tech_job_rows must succeed and return the seeded job').toBeTruthy()
  expect(JSON.stringify(jobs.data ?? [])).not.toMatch(/42\.5|"cost"/)
  expect(JSON.stringify(seededJob!.data)).not.toMatch(/42\.5|"cost"/)
})

test('tech_quote_rows and tech_catalog_rows carry no cost field', async ({ team }, info) => {
  const qid = `q-${rand()}`
  const cid = `c-${rand()}`
  const secret = { id: 'l1', name: 'Spring', qty: 1, price: 120, cost: 37.77 }
  const q = await admin.from('quotes').insert({ org_id: team.orgId, id: qid, number: 9002, deleted: false, data: { id: qid, status: 'draft', customer: { name: 'Cost Check' }, options: [{ id: 'o1', name: 'Good', items: [secret] }], addOns: [{ id: 'a1', name: 'Add', price: 10, cost: 3.33 }] } })
  expect(q.error).toBeNull()
  const c = await admin.from('catalog_items').insert({ org_id: team.orgId, id: cid, position: 0, deleted: false, data: { id: cid, name: 'Spring', price: 120, cost: 37.77, variants: [{ id: 'v1', name: 'Big', price: 150, cost: 50.5 }] } })
  expect(c.error).toBeNull()
  const tech = await createUser(team, 'tech', `tech-cost-${info.workerIndex}-${rand()}`)
  const { client } = await clientFor(tech.email)

  const quotes = await client.rpc('tech_quote_rows', { p_org_id: team.orgId, p_since: null })
  expect(quotes.error).toBeNull()
  const mine = (quotes.data as Array<{ id: string, data: unknown }>).find((r) => r.id === qid)
  expect(mine, 'the tech can see the quote').toBeTruthy()
  expect(JSON.stringify(mine!.data)).not.toMatch(/"cost"/)
  expect(JSON.stringify(mine!.data)).toContain('"price":120')

  const catalog = await client.rpc('tech_catalog_rows', { p_org_id: team.orgId, p_since: null })
  expect(catalog.error).toBeNull()
  const item = (catalog.data as Array<{ id: string, data: unknown }>).find((r) => r.id === cid)
  expect(item, 'the tech can see the catalog item').toBeTruthy()
  expect(JSON.stringify(item!.data)).not.toMatch(/"cost"/)
  expect(JSON.stringify(item!.data)).toContain('"price":150')

  // The raw table is closed to them as well.
  expect((await client.from('catalog_items').select('data').eq('org_id', team.orgId)).data ?? []).toEqual([])
})

test('a tech cannot upload, replace or remove a company logo; an owner can upload', async ({ team }, info) => {
  const tech = await createUser(team, 'tech', `tech-logo-${info.workerIndex}-${rand()}`)
  const { client } = await clientFor(tech.email)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64')
  const path = `${team.orgId}/logo-${rand()}.png`

  const up = await client.storage.from('logos').upload(path, png, { contentType: 'image/png' })
  expect(up.error).not.toBeNull()
  expect((await admin.storage.from('logos').list(team.orgId)).data?.some((f) => path.endsWith(f.name))).toBeFalsy()

  // The office can: proves the refusal above is the role, not a bad file.
  const { client: owner } = await clientFor(team.owner.email)
  const ok = await owner.storage.from('logos').upload(path, png, { contentType: 'image/png' })
  expect(ok.error).toBeNull()
  // The tech may not overwrite or delete it.
  const over = await client.storage.from('logos').upload(path, png, { contentType: 'image/png', upsert: true })
  expect(over.error).not.toBeNull()
  await client.storage.from('logos').remove([path])
  expect((await admin.storage.from('logos').list(team.orgId)).data?.some((f) => path.endsWith(f.name))).toBeTruthy()
  await admin.storage.from('logos').remove([path])
})
