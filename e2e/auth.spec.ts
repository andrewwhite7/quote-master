import { createClient } from '@supabase/supabase-js'
import { test, expect, admin, createUser, stubCodeEmail, submitCode } from './fixtures'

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
