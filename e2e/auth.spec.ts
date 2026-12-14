import { createClient } from '@supabase/supabase-js'
import { test, expect, admin, createUser, stubCodeEmail, submitCode, codeField } from './fixtures'

test.describe('signed out', () => {
  test.use({ signedIn: false })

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

  // Untagged tests run only in Chromium. WebKit can split a fill into multiple changes.
  test('filling the entire code signs in automatically', async ({ page, team }) => {
    const tech = await createUser(team, 'tech', 'autofill')
    await stubCodeEmail(page)
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
    await codeField(page).fill(data.properties.email_otp)
    await expect(page).toHaveURL('/')
  })

  test('unknown email goes to prefilled signup without creating a user', async ({ page }) => {
    const email = `nobody+${Date.now()}@example.com`
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    await expect(page.getByRole('alert')).toContainText(`No account exists for ${email}. Sign up to get started.`)
    await page.getByTestId('to-signup').click()
    await expect(page.getByTestId('signup-email')).toHaveValue(email)
    const { data, error } = await admin.auth.admin.listUsers({ perPage: 200 })
    if (error) throw error
    expect(data.users.some((u) => u.email === email)).toBe(false)
  })

  test('signup verifies the existing user and opens their original company', async ({ page, team }) => {
    const tech = await createUser(team, 'tech', 'returning')
    await stubCodeEmail(page)
    await page.goto('/signup')
    await page.getByTestId('signup-email').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a code' }).click()
    const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
    if (error) throw error
    await page.getByTestId('signup-code').pressSequentially(data.properties.email_otp)
    const verified = page.waitForResponse(r => r.url().includes('/auth/v1/verify') && r.request().method() === 'POST')
    await page.getByRole('button', { name: 'Continue', exact: true }).click()
    expect((await (await verified).json()).user.id).toBe(tech.id)
    await expect(page).toHaveURL('/')
    const memberships = await admin.from('members').select('org_id').eq('user_id', tech.id)
    expect(memberships.data).toEqual([{ org_id: team.orgId }])
  })

  for (const entry of ['login', 'confirm']) {
    test(`${entry} sends a verified user without a company to setup`, async ({ page, team }) => {
      const user = await createUser({ ...team, orgId: '' }, 'tech', 'no-company')
      const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: user.email })
      if (error) throw error
      if (entry === 'login') {
        await stubCodeEmail(page)
        await page.goto('/login')
        await page.getByLabel('Work email').fill(user.email)
        await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
        await submitCode(page, data.properties.email_otp)
      } else {
        await page.goto(`/confirm?token_hash=${data.properties.hashed_token}&type=magiclink&next=/customers`)
      }
      await expect(page).toHaveURL('/onboarding')
      await expect(page.getByTestId('joining-line')).toBeVisible()
    })
  }

  test('a wrong code is rejected', async ({ page, team }) => {
    const tech = await createUser(team, 'tech', 'badcode')
    await stubCodeEmail(page)
    await page.goto('/login')
    await page.getByPlaceholder('you@email.com').fill(tech.email)
    await page.getByRole('button', { name: 'Email me a sign-in code' }).click()
    await submitCode(page, '00000000')
    await expect(page.getByText('That code is wrong or expired')).toBeVisible()
    await expect(page).toHaveURL(/\/login/)
  })

  test('an existing account signs in with a password', async ({ page, team }) => {
    // Password exists only on this throwaway user. Nothing here sets a password
    // for a real account, a seed, or a migration.
    const email = `e2e-pw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`
    const password = 'e2e-password-not-real'
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true })
    if (error || !data.user) throw error ?? new Error('no user')
    team.users.push(data.user.id)
    const { error: memberError } = await admin.from('members').insert({
      org_id: team.orgId, user_id: data.user.id, role: 'tech', email, active: true,
    })
    if (memberError) throw memberError

    await page.goto('/login')
    await expect(page.getByRole('button', { name: 'Have a password?' })).toBeVisible()
    await expect(page.getByText(/forgot password/i)).toHaveCount(0)
    const signup = page.getByTestId('to-signup')
    await expect(signup).toBeVisible()
    await expect(signup).toHaveText('Sign up')
    await expect(signup).toHaveAttribute('href', '/signup')
    await expect(page.getByText(/create an account/i)).toHaveCount(0)
    await page.getByRole('button', { name: 'Have a password?' }).click()
    await page.getByLabel('Work email').fill(email)
    await page.getByLabel('Password').fill('wrong-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByText("That email or password isn't right.")).toBeVisible()
    await expect(page).toHaveURL(/\/login/)

    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page).toHaveURL('/')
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
