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
  const { page: tp, ctx } = await techPage(browser, team, info)
  await tp.goto(`/q/${qid}`)
  await expect(tp.locator('.opt-ed .total').first()).toHaveText('$799')
  await expect(tp.getByRole('button', { name: 'Mark approved', exact: true })).toHaveCount(0)
  await tp.locator('.opt-ed .summary').first().click()
  const opt = tp.locator('.opt-ed').first()
  await expect(opt.getByTestId('locked-price').first()).toHaveText('$799')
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
  await expect(tp.locator('.opt-ed .total').first()).toHaveText('$2,397')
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
