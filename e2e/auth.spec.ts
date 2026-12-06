import { createClient } from '@supabase/supabase-js'
import { test, expect, admin, createUser, stubCodeEmail, codeField, submitCode } from './fixtures'

test.describe('signed out', () => {
  test.use({ signedIn: false })

  test('any screen sends you to sign in', async ({ page }) => {
    await page.goto('/customers')
    await expect(page).toHaveURL(/\/login\?next=(\/|%2F)customers/)
    await expect(page.getByRole('button', { name: 'Email me a sign-in code' })).toBeVisible()
  })

  test('a team member signs in with an email code and lands where they were going', async ({ page, team }) => {
    const tech = await createUser(team, 'tech', 'login')
    await stubCodeEmail(page)
    await page.goto('/customers')
    await expect(page).toHaveURL(/\/login\?next=(\/|%2F)customers/)
    await page.getByPlaceholder('you@email.com').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
    await submitCode(page, data.properties.email_otp)
    await expect(page).toHaveURL('/customers')
    await expect(page.getByRole('heading', { name: 'Customers', level: 1 })).toBeVisible()
  })

  // Paste or iPhone "From Mail" autofill drops the whole code in at once and
  // login.vue submits it with no button press. Everything else signs in by
  // typing the code and tapping Sign in, so this is the only test of that path.
  test('a pasted or autofilled code signs in on its own', async ({ page, team, browserName }) => {
    // #70: WebKit's fill() is not one change, so the watcher never runs there.
    // That may be a harness quirk or a real Safari bug; check "From Mail" on an iPhone.
    test.fixme(browserName === 'webkit', 'Auto-submit on paste does not fire under Playwright WebKit (#70)')
    const tech = await createUser(team, 'tech', 'paste')
    await stubCodeEmail(page)
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
    await expect(codeField(page)).toBeVisible({ timeout: 15_000 })
    await codeField(page).fill(data.properties.email_otp)
    await expect(page).toHaveURL('/')
  })

  test('an email that is not on any team is refused, and no account is created', async ({ page }) => {
    const email = `nobody-${Date.now()}@example.com`
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    await expect(page.getByText(`${email} isn't on a team yet`)).toBeVisible()
    const { data } = await admin.auth.admin.listUsers({ perPage: 200 })
    expect(data.users.some((u) => u.email === email)).toBe(false)
  })

  test('a wrong code is rejected', async ({ page, team }) => {
    const tech = await createUser(team, 'tech', 'badcode')
    await stubCodeEmail(page)
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    await submitCode(page, '00000000')
    await expect(page.getByText('That code is wrong or expired')).toBeVisible()
    // Typing a code digit by digit needs the button instead.
    await codeField(page).fill('')
    await codeField(page).pressSequentially('11111111')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByText('That code is wrong or expired')).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
  })

  test('Continue with Google goes to Google via Supabase', async ({ page }) => {
    const settings = await (await fetch(`${process.env.SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: process.env.SUPABASE_ANON_KEY! } })).json() as { external?: Record<string, boolean> }
    test.skip(!settings.external?.google, 'Google sign-in is off in this environment')
    await page.goto('/login')
    const googleReq = page.waitForRequest((r) => r.url().startsWith('https://accounts.google.com/'))
    await page.getByRole('button', { name: 'Continue with Google' }).click()
    const url = new URL((await googleReq).url())
    expect(url.searchParams.get('client_id')).toMatch(/\.apps\.googleusercontent\.com$/)
    expect(url.searchParams.get('redirect_uri')).toMatch(/\.supabase\.co\/auth\/v1\/callback$/)
  })

  test('a Google account that is not on the team gets a clear message', async ({ page }) => {
    await page.goto('/confirm?error=access_denied&error_description=Signups+not+allowed+for+this+instance')
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByText('not on a team')).toBeVisible()
  })

  test('customer quote links work without signing in', async ({ page }) => {
    await page.goto('/view#not-a-real-quote')
    await expect(page.getByText("This quote link didn't open")).toBeVisible()
    await expect(page).toHaveURL(/\/view/)
  })
})

test('a removed team member loses access immediately, even with a valid session', async ({ team }) => {
  const tech = await createUser(team, 'tech', 'removed')
  const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
  const asTech = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false } })
  await asTech.auth.verifyOtp({ email: tech.email, token: data.properties.email_otp, type: 'email' })
  expect((await asTech.from('organizations').select('id')).data).toHaveLength(1)

  await admin.from('members').update({ active: false }).eq('org_id', team.orgId).eq('user_id', tech.id)

  expect((await asTech.from('organizations').select('id')).data).toEqual([])
  expect((await asTech.from('quotes').select('id')).data).toEqual([])
  const { error } = await asTech.from('quotes').insert({ org_id: team.orgId, id: 'x', data: {} })
  expect(error).not.toBeNull()
})
