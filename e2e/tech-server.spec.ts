// #103: server-side checks for the tech role against the real database and its
// real policies and routes. Nothing here is mocked: RLS, the tech_* functions,
// storage policies and the Nitro routes are all the ones the app ships.
import { test, expect, admin, createUser } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

async function clientFor(email: string) {
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { error } = await client.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  expect(error).toBeNull()
  const token = (await client.auth.getSession()).data.session!.access_token
  return { client, token }
}

test('a tech cannot read invoices, and the invoice link and email routes answer 403', async ({ page, team }, info) => {
  const invoiceId = `inv-${rand()}`
  const { error } = await admin.from('invoices').insert({ org_id: team.orgId, id: invoiceId, number: 9001, deleted: false, data: { id: invoiceId, status: 'sent', jobId: 'j-none', total: 100, customer: { name: 'Server Check', email: 'customer@example.com' } } })
  expect(error).toBeNull()
  const tech = await createUser(team, 'tech', `tech-inv-${info.workerIndex}-${rand()}`)
  const { client, token } = await clientFor(tech.email)

  // RLS: the tech's own select returns no rows (not an error, no leak).
  const read = await client.from('invoices').select('id, data').eq('org_id', team.orgId)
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
