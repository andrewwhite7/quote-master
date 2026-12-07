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
