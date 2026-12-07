// QA sign-in (/qa-login): passphrase → signed in to the QA test company, no
// inbox. The flag-off case (the route isn't there at all) is checked by
// curl in the release notes, since the test server runs with it on.
//
// The QA account here is throwaway: each run creates its own QA company, user
// and owner membership (email in E2E_QA_EMAIL, which playwright.config.ts also
// gives the web server), and deletes them afterwards. The real /qa-login code
// path and real rows are used; the shared QA Sandbox company is never read.
import { createClient } from '@supabase/supabase-js'
import { test, expect, admin } from './fixtures'

const QA_SECRET = 'e2e-only-qa-passphrase-not-a-real-one'
// These are the only tests that sign into the shared QA Sandbox company.
// Keep them in one worker so two sign-ins never run at the same time.
test.describe.configure({ mode: 'serial' })
test.use({ signedIn: false })
test.describe.configure({ mode: 'serial' })

const QA_EMAIL = process.env.E2E_QA_EMAIL!
const RUN_ID = QA_EMAIL.split('@')[0]!.replace('e2e-qa-', '')
let qaOrgId = ''
let qaUserId = ''

async function removeStale() {
  const cutoff = Date.now() - 3 * 3600_000
  const { data: orgs } = await admin.from('organizations').select('id, created_at').like('name', 'E2E QA Sandbox %').lt('created_at', new Date(cutoff).toISOString())
  for (const o of orgs ?? []) await admin.from('organizations').delete().eq('id', o.id)
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 })
  for (const u of list?.users ?? []) {
    if (u.email?.startsWith('e2e-qa-') && u.email.endsWith('@example.com') && new Date(u.created_at).getTime() < cutoff) await admin.auth.admin.deleteUser(u.id)
  }
}

test.beforeAll(async () => {
  expect(QA_EMAIL).toMatch(/^e2e-qa-.+@example\.com$/)
  const { data: org, error: e1 } = await admin.from('organizations')
    .insert({ name: `E2E QA Sandbox ${RUN_ID}`, qa_sandbox: true }).select('id').single()
  if (e1) throw e1
  qaOrgId = org.id
  const { data: u, error: e2 } = await admin.auth.admin.createUser({ email: QA_EMAIL, email_confirm: true })
  if (e2) throw e2
  qaUserId = u.user.id
  const { error: e3 } = await admin.from('members').insert({ org_id: qaOrgId, user_id: qaUserId, role: 'owner', email: QA_EMAIL, active: true })
  if (e3) throw e3
})

test.afterAll(async () => {
  if (qaOrgId) await admin.from('organizations').delete().eq('id', qaOrgId) // cascades to members
  if (qaUserId) await admin.auth.admin.deleteUser(qaUserId)
  await removeStale().catch(() => {})
})

test('QA passphrase signs in to the QA company in under 10 seconds, no email', async ({ page }) => {
  const started = Date.now()
  await page.goto('/qa-login')
  await page.getByLabel('QA passphrase').fill(QA_SECRET)
  await page.getByRole('button', { name: 'Sign in as QA' }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  expect(Date.now() - started).toBeLessThan(10_000)
  // Signed in as the QA owner, inside the QA company only.
  const m = await page.evaluate(() => JSON.parse(localStorage.getItem('qm.membership') || 'null'))
  expect(m).toMatchObject({ email: QA_EMAIL, role: 'owner' })
  const { data: org } = await admin.from('organizations').select('name, qa_sandbox').eq('id', m.orgId).single()
  expect(org).toMatchObject({ qa_sandbox: true })
  expect(org!.name).not.toMatch(/^TrueSafe Garage Door Repair$/)
  // Owner rights there: the pricebook and team screens are available.
  await page.goto('/team')
  await expect(page.getByRole('button', { name: /Add|Invite/ }).first()).toBeVisible()
  // The token used for this was removed from the address bar.
  expect(page.url()).not.toContain('token_hash')
})

test('wrong passphrase is refused', async ({ page }) => {
  await page.goto('/qa-login')
  await page.getByLabel('QA passphrase').fill('definitely-not-the-passphrase')
  await page.getByRole('button', { name: 'Sign in as QA' }).click()
  await expect(page.getByRole('alert')).toHaveText('Wrong passphrase.')
  await page.goto('/')
  await expect(page).toHaveURL(/\/login/) // not signed in
})

test('the normal sign-in screen shows nothing about QA', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('button', { name: 'Email me a sign-in code' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText(/QA|passphrase|password/i)
  expect(await page.locator('a[href*="qa"]').count()).toBe(0)
})

test('an owner can’t flag their own company as the QA company', async ({ team }) => {
  const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email: team.owner.email })
  const owner = createClient(process.env.SUPABASE_URL!, (process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY)!, { auth: { persistSession: false } })
  const { error: e1 } = await owner.auth.verifyOtp({ token_hash: data.properties!.hashed_token, type: 'magiclink' })
  expect(e1).toBeNull()
  await owner.from('organizations').update({ qa_sandbox: true, name: 'renamed by owner' }).eq('id', team.orgId)
  const { data: org } = await admin.from('organizations').select('name, qa_sandbox').eq('id', team.orgId).single()
  expect(org!.name).toBe('renamed by owner') // the update itself went through…
  expect(org!.qa_sandbox).toBe(false) // …but the QA flag didn't
})

// Found Dec 3: on the address people normally use, the browser had the app's
// offline cache (service worker) installed, and it answered /qa-login with the
// cached app, which said "Page not found". New deployment addresses had no
// cache, so they worked.
test('QA sign-in works in a browser that already has the app’s offline cache', async ({ page }) => {
  await page.goto('/login')
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
  await page.goto('/qa-login')
  await expect(page.getByLabel('QA passphrase')).toBeVisible()
  await page.getByLabel('QA passphrase').fill(QA_SECRET)
  await page.getByRole('button', { name: 'Sign in as QA' }).click()
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
})
