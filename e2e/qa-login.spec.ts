// QA sign-in (/qa-login): passphrase → signed in to the QA test company, no
// inbox. The flag-off case (the route isn't there at all) is checked by
// curl in the release notes, since the test server runs with it on.
//
// The QA account is throwaway: e2e/qa-account.setup.ts (Playwright globalSetup)
// creates one QA company, user and owner membership per run, with the email in
// E2E_QA_EMAIL, which playwright.config.ts also gives the web server. It is
// deleted when the run ends. The real /qa-login code path and real rows are
// used; the shared QA Sandbox company is never read.
import { createClient } from '@supabase/supabase-js'
import { test, expect, admin, stubCodeEmail } from './fixtures'

const QA_SECRET = 'e2e-only-qa-passphrase-not-a-real-one'
test.use({ signedIn: false })
// One QA account per run and the server takes one QA_LOGIN_EMAIL, so run these
// in order in one worker: two sign-ins for the same user never overlap.
test.describe.configure({ mode: 'serial' })

const QA_EMAIL = process.env.E2E_QA_EMAIL!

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

// Capture only the disposable Sandbox screens, never the OTP or callback URL.
test.describe('email account routing', () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== 'chromium', 'one shared QA owner per run')
  })

  test('unknown email goes to prefilled signup without creating a user', async ({ page }, info) => {
    const email = `nobody+${Date.now()}@example.com`
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(email)
    const otp = page.waitForRequest(r => r.url().includes('/auth/v1/otp') && r.method() === 'POST')
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    expect((await otp).postDataJSON().create_user).toBe(false)
    await expect(page.locator('#login-missing')).toHaveText(`No account exists for ${email}. Sign up to get started.`)
    await expect(page.getByText('Joining a team? Ask your admin to invite this email.')).toBeVisible()
    await expect(page.getByTestId('to-signup')).toHaveClass(/primary/)
    await expect(page.getByRole('button', { name: 'Email me a sign-in code' })).toBeDisabled()
    await page.screenshot({ path: info.outputPath('auth-unknown.png') })
    await page.getByTestId('to-signup').click()
    await expect(page.getByTestId('signup-email')).toHaveValue(email)
    await page.screenshot({ path: info.outputPath('auth-prefill.png') })
  })

  test('signup verifies the existing user and opens their original company', async ({ page }, info) => {
    const { data: original, error: lookupError } = await admin.from('members')
      .select('user_id, org_id').eq('email', QA_EMAIL).single()
    if (lookupError) throw lookupError
    const { data: org } = await admin.from('organizations').select('qa_sandbox').eq('id', original.org_id).single()
    expect(org?.qa_sandbox).toBe(true)
    await stubCodeEmail(page)
    await page.goto('/signup')
    await page.getByTestId('signup-email').fill(QA_EMAIL)
    await page.getByRole('button', { name: 'Email me a code' }).click()
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: QA_EMAIL })
    if (error) throw error
    await page.getByTestId('signup-code').pressSequentially(data.properties.email_otp)
    const verified = page.waitForResponse(r => r.url().includes('/auth/v1/verify') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    const result = await verified
    expect((await result.json()).user.id).toBe(original.user_id)
    await expect(page).toHaveURL('/')
    await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
    const memberships = await admin.from('members').select('user_id, org_id').eq('email', QA_EMAIL)
    expect(memberships.data).toEqual([original])
    await page.screenshot({ path: info.outputPath('auth-existing.png') })
  })
})

// Both tests share one tech email (QA email + +tech), so they must not overlap
// across workers or device projects: serial, and chromium only.
test.describe('technician sign-in', () => {
test.describe.configure({ mode: 'serial' })
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'shared tech email: chromium project only')
})

test('?role=technician signs in as a non-owner in the same QA company, and repeats cleanly', async ({ page }) => {
  const { data: ownerRows } = await admin.from('members').select('org_id').eq('email', QA_EMAIL)
  const qaOrg = ownerRows![0]!.org_id
  for (let i = 0; i < 2; i++) { // second pass proves the tech setup is idempotent
    await page.context().clearCookies()
    await page.goto('/qa-login?role=technician')
    await page.getByLabel('QA passphrase').fill(QA_SECRET)
    await page.getByRole('button', { name: 'Sign in as QA' }).click()
    await expect(page.getByRole('heading', { name: 'My Day', exact: true })).toBeVisible()
    const m = await page.evaluate(() => JSON.parse(localStorage.getItem('qm.membership') || 'null'))
    expect(m.role).not.toBe('owner')
    expect(m).toMatchObject({ role: 'tech', orgId: qaOrg })
    await page.evaluate(() => localStorage.clear())
  }
  const [local, domain] = QA_EMAIL.split('@')
  const { data: rows } = await admin.from('members').select('org_id, role').eq('email', `${local}+tech@${domain}`)
  expect(rows).toEqual([{ org_id: qaOrg, role: 'tech' }]) // one membership, QA company only
})

test('technician sign-in is refused when the tech is on another company', async ({ page, team }) => {
  const [local, domain] = QA_EMAIL.split('@')
  const techEmail = `${local}+tech@${domain}`
  const { data: u, error } = await admin.auth.admin.createUser({ email: techEmail, email_confirm: true })
  let userId: string
  if (error) { // already there from the test above
    userId = ''
    for (let p = 1; p < 20 && !userId; p++) {
      const { data: list } = await admin.auth.admin.listUsers({ page: p, perPage: 200 })
      userId = list?.users.find((x) => x.email === techEmail)?.id ?? ''
      if (!list || list.users.length < 200) break
    }
    expect(userId).not.toBe('')
  } else userId = u.user.id
  await admin.from('members').upsert({ org_id: team.orgId, user_id: userId, role: 'tech', email: techEmail, active: true }, { onConflict: 'org_id,user_id' })
  try {
    await page.goto('/qa-login?role=technician')
    await page.getByLabel('QA passphrase').fill(QA_SECRET)
    await page.getByRole('button', { name: 'Sign in as QA' }).click()
    await expect(page.getByRole('alert')).toContainText('isn’t set up')
    await page.goto('/')
    await expect(page).toHaveURL(/\/login/) // not signed in
  } finally {
    await admin.from('members').delete().eq('org_id', team.orgId).eq('user_id', userId)
  }
})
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
  // "Have a password?" is the real sign-in path. This screen still must not mention QA.
  await expect(page.locator('body')).not.toContainText(/QA|passphrase/i)
  await expect(page.getByRole('button', { name: 'Have a password?' })).toBeVisible()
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
