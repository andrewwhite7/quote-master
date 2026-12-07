// QA sign-in (/qa-login): passphrase → signed in to the QA test company, no
// inbox. The flag-off case (the route isn't there at all) is checked by
// curl in the release notes, since the test server runs with it on.
import { test, expect, admin } from './fixtures'

const QA_SECRET = 'e2e-only-qa-passphrase-not-a-real-one'
test.use({ signedIn: false })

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
  expect(m).toMatchObject({ email: 'truesafegaragedoors+qa@gmail.com', role: 'owner' })
  const { data: org } = await admin.from('organizations').select('name, qa_sandbox').eq('id', m.orgId).single()
  expect(org).toMatchObject({ qa_sandbox: true })
  expect(org!.name).not.toMatch(/^TrueSafe Garage Door Repair$/)
  // Owner rights there: the pricebook and team screens are available.
  await page.goto('/team')
  await expect(page.getByRole('button', { name: /Add|Invite/ }).first()).toBeVisible()
  // The token used for this was removed from the address bar.
  expect(page.url()).not.toContain('token_hash')
})
