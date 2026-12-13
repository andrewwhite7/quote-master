// Dec 3 retest decisions: owner "mark approved" is a real approval that makes
// the job; techs quote at pricebook prices and don't get backups or the
// approve override.
import type { Browser, Page, TestInfo } from '@playwright/test'
import { test, expect, admin, createUser, newQuote, dbQuote, signIn, type Team } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const jobsFor = async (orgId: string, quoteId: string) =>
  (await admin.from('jobs').select('id, data, deleted').eq('org_id', orgId).eq('deleted', false)).data!
    .filter((j) => j.data.quoteId === quoteId)

async function techPage(browser: Browser, team: Team, info: TestInfo) {
  const tech = await createUser(team, 'tech', `tech-roles-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await signIn(page, tech.email)
  return { tech, page, ctx }
}
async function techClientFor(email: string) {
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  const { error } = await client.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  expect(error).toBeNull()
  return client
}
async function savedQuote(page: Page, orgId: string, name: string) {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(orgId, id))?.customer_name).toBe(name)
  return id
}

test('techs: no mark-approved, no price editing, no custom-priced lines, no backup or cost settings', async ({ page, browser, team }, info) => {
  const qid = await savedQuote(page, team.orgId, `Tech Locked ${rand()}`)
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, qid))?.status).toBe('sent')
  // A new quote takes its prices from the shared springs template, and the
  // company is shared per worker: catalog-push.spec reprices that template
  // (pair line to $700, then a catalog push to $801). Don't assume the seed
  // price — read the price this quote actually carries and check the tech
  // sees exactly that, locked.
  const officePrice = (await dbQuote(team.orgId, qid))!.data.options[0].items[0].price as number
  const asMoney = (n: number) => `$${n.toLocaleString('en-US')}`
  const { page: tp, ctx } = await techPage(browser, team, info)
  await tp.goto(`/q/${qid}`)
  await expect(tp.locator('.opt-ed .total').first()).toHaveText(asMoney(officePrice))
  await expect(tp.getByRole('button', { name: 'Mark approved', exact: true })).toHaveCount(0)
  await tp.locator('.opt-ed .summary').first().click()
  const opt = tp.locator('.opt-ed').first()
  await expect(opt.getByTestId('locked-price').first()).toHaveText(asMoney(officePrice))
  await expect(opt.getByRole('textbox', { name: 'Price', exact: true })).toHaveCount(0)
  await expect(opt.locator('.money-in input')).toHaveCount(0)
  // Office lines and options can't be removed or cut down.
  await expect(opt.getByRole('button', { name: 'Remove item' })).toHaveCount(0)
  await expect(opt.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0)
  const officeQty = opt.locator('.item').first().locator('input.qty')
  // Tap first: − stops at the office quantity, + adds one.
  const firstItem = opt.locator('.item').first()
  await expect(firstItem.getByRole('button', { name: 'Decrease quantity' })).toBeDisabled()
  await firstItem.getByRole('button', { name: 'Increase quantity' }).click()
  await expect(officeQty).toHaveValue('2')
  await firstItem.getByRole('button', { name: 'Decrease quantity' }).click()
  await expect(officeQty).toHaveValue('1')
  await expect(firstItem.getByRole('button', { name: 'Decrease quantity' })).toBeDisabled()
  await officeQty.fill('2.5') // whole numbers only, rounded up
  await officeQty.blur()
  await expect(officeQty).toHaveValue('3')
  await expect(tp.locator('.opt-ed .total').first()).toHaveText(asMoney(officePrice * 3))
  await opt.getByRole('button', { name: 'Add line item' }).click()
  await expect(tp.getByRole('button', { name: /Custom item/ })).toHaveCount(0)
  // What the tech adds, they can take back off.
  await tp.getByPlaceholder('Search pricebook').fill('Safety Club')
  await tp.locator('.sheet .list-row', { hasText: 'Safety Club' }).first().click()
  await expect(opt.locator('.item')).toHaveCount(2)
  await expect(opt.getByRole('button', { name: 'Remove item' })).toHaveCount(1)
  await opt.getByRole('button', { name: 'Remove item' }).click()
  await expect(opt.locator('.item')).toHaveCount(1)
  // The Undo toast stays 10s and, on a phone, can sit over the buttons below; let it go first.
  await expect(tp.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0, { timeout: 15_000 })
  await expect(tp.locator('.list-row.extra .money-in')).toHaveCount(0)
  await expect(tp.locator('.list-row.extra').getByRole('button', { name: 'Remove' })).toHaveCount(0)
  await tp.getByRole('button', { name: 'Add extra' }).click()
  await expect(tp.getByRole('button', { name: /Custom item/ })).toHaveCount(0)
  await tp.getByRole('button', { name: 'Cancel' }).click()
  await tp.goto('/settings')
  await expect(tp.getByText('managed by your owner or admin')).toBeVisible()
  await expect(tp.getByRole('button', { name: 'Download backup' })).toHaveCount(0)
  await expect(tp.getByText('Restore backup')).toHaveCount(0)
  await expect(tp.locator('input[type=file]')).toHaveCount(0)
  await expect(tp.getByText('Show my costs and gross margin')).toHaveCount(0)
  // The owner still has all of it.
  await page.goto('/settings')
  await expect(page.getByRole('button', { name: 'Download backup' })).toBeVisible()
  await expect(page.getByText('Show my costs and gross margin')).toBeVisible()
  await ctx.close()
})

test('server keeps tech uploads at office prices and refuses tech approvals without a signature', async ({ page, team }, info) => {
  const qid = await savedQuote(page, team.orgId, `Tech Server ${rand()}`)
  const tech = await createUser(team, 'tech', `tech-srv-${info.workerIndex}-${rand()}`)
  const client = await techClientFor(tech.email)
  const rows = (await client.rpc('tech_quote_rows', { p_org_id: team.orgId, p_since: null })).data!
  const safe = rows.find((r: { id: string }) => r.id === qid)!
  const upsert = (data: unknown, id = qid, number = safe.number) =>
    client.rpc('tech_upsert_quote', { p_org_id: team.orgId, p_id: id, p_number: number, p_data: data })
  // 1. Lowering an existing line's price (and a half quantity) doesn't stick.
  // The office prices are whatever this quote carries (the shared template
  // may have been repriced by another spec on this worker — see the first
  // test), so expectations come from the quote itself, not the seed values.
  const office0 = safe.data.options[0].items[0].price as number
  const office1 = safe.data.options[1].items[0].price as number
  const edited = structuredClone(safe.data)
  edited.options[0].items[0].price = office0 - 50
  edited.options[0].items[0].qty = 0.5
  edited.addOns[0].price = 1
  edited.note = 'tech edit'
  expect((await upsert(edited)).error).toBeNull()
  let saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.note).toBe('tech edit')
  expect(saved.options[0].items[0]).toMatchObject({ price: office0, qty: 1 })
  expect(saved.addOns[0].price).toBe(safe.data.addOns[0].price)
  expect(JSON.stringify(saved)).toContain('"cost"') // private costs still kept
  // 2. A duplicated option (new line ids, same office prices) is fine.
  const dup = structuredClone(saved)
  dup.options.push({ ...structuredClone(dup.options[1]), id: `dup-${rand()}`, items: dup.options[1].items.map((i: object) => ({ ...i, id: `dupi-${rand()}` })) })
  expect((await upsert(dup)).error).toBeNull()
  saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.options.at(-1).items[0].price).toBe(office1)
  // 3. A new freeform line with a made-up price is refused.
  const custom = structuredClone(saved)
  custom.options[0].items.push({ id: `c-${rand()}`, name: `Made up ${rand()}`, qty: 1, price: -200 })
  const refused = await upsert(custom)
  expect(refused.error?.message).toMatch(/Only owners and admins can set prices/)
  // 4. A pricebook line at a lowered price is put back to the pricebook price.
  const fromBook = structuredClone(saved)
  fromBook.options[0].items.push({ ...structuredClone(saved.options[1].items[0]), id: `pb-${rand()}`, price: 5 })
  expect((await upsert(fromBook)).error).toBeNull()
  saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.options[0].items.at(-1).price).toBe(office1)
  // 6. Never reduce a total: office lines, options and extras can't be removed
  // or cut down. What the tech added themselves, they can.
  const up = structuredClone(saved)
  up.options[1].items[0].qty = 3
  expect((await upsert(up)).error).toBeNull()
  const own = { ...structuredClone(saved.options[1].items[0]), id: `own-${rand()}`, qty: 2, addedBy: tech.id }
  delete own.cost
  const cut = structuredClone((await dbQuote(team.orgId, qid))!.data)
  const officeLine = cut.options[0].items[0].id
  const officeOption = cut.options[2].id
  cut.options[0].items = cut.options[0].items.slice(1) // remove an office line
  cut.options[1].items[0].qty = 1 // lower an office quantity
  cut.options.splice(2, 1) // remove an office option
  cut.addOns = [] // remove the office extra
  cut.options[1].items.push(own)
  expect((await upsert(cut)).error).toBeNull()
  saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.options[0].items.map((i: { id: string }) => i.id)).toContain(officeLine)
  expect(saved.options[1].items[0].qty).toBe(3)
  expect(saved.options.map((o: { id: string }) => o.id)).toContain(officeOption)
  expect(saved.addOns.length).toBe(safe.data.addOns.length)
  expect(saved.options[1].items.find((i: { id: string }) => i.id === own.id)).toMatchObject({ qty: 2, addedBy: tech.id })
  const undo = structuredClone(saved)
  undo.options[1].items = undo.options[1].items.filter((i: { id: string }) => i.id !== own.id)
  expect((await upsert(undo)).error).toBeNull()
  saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.options[1].items.some((i: { id: string }) => i.id === own.id)).toBe(false)
  // 5. No mark-approved for techs: an unsigned approval or a bare status flip is dropped.
  const marked = structuredClone(saved)
  marked.status = 'approved'
  marked.approval = { optionId: saved.options[0].id, addOnIds: [], total: 1, signedName: 'X', at: new Date().toISOString(), via: 'owner' }
  expect((await upsert(marked)).error).toBeNull()
  saved = (await dbQuote(team.orgId, qid))!.data
  expect(saved.approval).toBeUndefined()
  expect(saved.status).not.toBe('approved')
  expect((await jobsFor(team.orgId, qid)).length).toBe(0)
})

test('people outside the company — never on it, or a removed tech — can’t read, save or delete its quotes and jobs', async ({ page, team }, info) => {
  const name = `Outsider Check ${rand()}`
  const qid = await savedQuote(page, team.orgId, name)
  const before = (await dbQuote(team.orgId, qid))!
  // A signed-in account on no team at all (no members row anywhere).
  const { data: made, error: e } = await admin.auth.admin.createUser({ email: `e2e-outsider-${info.workerIndex}-${rand()}@example.com`, email_confirm: true })
  if (e) throw e
  team.users.push(made.user.id)
  // A tech who was on the team and has been switched off.
  const removed = await createUser(team, 'tech', `tech-off-${info.workerIndex}-${rand()}`)
  await admin.from('members').update({ active: false }).eq('org_id', team.orgId).eq('user_id', removed.id)

  for (const email of [made.user.email!, removed.email]) {
    const c = await techClientFor(email)
    const p = { p_org_id: team.orgId }
    const calls = {
      tech_quote_rows: c.rpc('tech_quote_rows', { ...p, p_since: null }),
      tech_job_rows: c.rpc('tech_job_rows', { ...p, p_since: null }),
      tech_upsert_quote: c.rpc('tech_upsert_quote', { ...p, p_id: qid, p_number: before.number, p_data: { ...before.data, note: 'outsider' } }),
      tech_upsert_job: c.rpc('tech_upsert_job', { ...p, p_id: `outsider-${rand()}`, p_data: { id: 'x' } }),
      tech_delete_quotes: c.rpc('tech_delete_quotes', { ...p, p_ids: [qid] }),
      tech_delete_jobs: c.rpc('tech_delete_jobs', { ...p, p_ids: ['x'] }),
    }
    for (const [fn, call] of Object.entries(calls)) {
      const r = await call
      expect(r.error?.message, `${fn} as ${email}`).toMatch(/not authorized/i)
    }
  }
  const after = (await dbQuote(team.orgId, qid))!
  expect(after.data.note).toBe(before.data.note)
  expect(after.deleted).toBeFalsy()
})

// #204: the refusal the tech device saw on its first login. Runs against the
// real database and its real policies (no mocked RLS): a tech cannot create or
// update a job assigned to someone else, and the job is left unchanged.
test('a tech cannot upsert a job assigned to someone else (42501) and the row is untouched', async ({ team }, info) => {
  const tech = await createUser(team, 'tech', `tech-job-${info.workerIndex}-${rand()}`)
  const other = await createUser(team, 'tech', `tech-other-${info.workerIndex}-${rand()}`)
  const c = await techClientFor(tech.email)
  const jobId = `refuse-${rand()}`
  const data = { id: jobId, status: 'scheduled', assigneeId: other.id, items: [] }

  // New job assigned to another tech.
  const created = await c.rpc('tech_upsert_job', { p_org_id: team.orgId, p_id: jobId, p_data: data, p_rev: 0 })
  expect(created.error?.code).toBe('42501')
  expect((await admin.from('jobs').select('id').eq('org_id', team.orgId).eq('id', jobId)).data).toEqual([])

  // Existing job the office gave to the other tech: tech may not rewrite it.
  await admin.from('jobs').insert({ org_id: team.orgId, id: jobId, data, deleted: false })
  const updated = await c.rpc('tech_upsert_job', { p_org_id: team.orgId, p_id: jobId, p_data: { ...data, status: 'completed' }, p_rev: 0 })
  expect(updated.error?.code).toBe('42501')
  const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).single()).data!
  expect(row.data.status).toBe('scheduled')
})
