import { test, expect, admin, stubCodeEmail } from './fixtures'

test('owner adds a tech; the tech can quote but not change the pricebook or settings', async ({ page, browser, team }, info) => {
  const email = `e2e-invite-${Date.now()}@example.com`
  await page.goto('/team')
  await page.getByRole('button', { name: '+ Add' }).click()
  await page.getByPlaceholder('Mike Torres').fill('Invited Tech')
  await page.getByPlaceholder('mike@email.com').fill(email)
  await page.getByRole('button', { name: 'Add to team' }).click()
  await expect(page.getByText(`${email} is on the team.`)).toBeVisible()
  const { data: m } = await admin.from('members').select('user_id, role, active').eq('org_id', team.orgId).eq('email', email).single()
  team.users.push(m.user_id)
  expect(m).toMatchObject({ role: 'tech', active: true })

  // The tech signs in on their own phone.
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const tech = await (await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })).newPage()
  await stubCodeEmail(tech)
  await tech.goto(`/login?email=${encodeURIComponent(email)}`)
  await expect(tech.getByPlaceholder('you@email.com')).toHaveValue(email)
  await tech.getByRole('button', { name: 'Email me a sign-in code' }).click()
  const { data } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  await tech.locator('input[autocomplete="one-time-code"]').fill(data.properties.email_otp)
  await expect(tech).toHaveURL('/')

  await expect(tech.getByRole('navigation').getByRole('link', { name: 'Pricebook' })).toHaveCount(0)
  await tech.goto('/pricebook')
  await expect(tech).toHaveURL('/')
  await expect(tech.getByText(/GM|gross margin/i)).toHaveCount(0)
  await tech.goto('/settings')
  await expect(tech.getByText('managed by your owner or admin')).toBeVisible()
  await expect(tech.getByRole('textbox', { name: 'Business name' })).toBeDisabled()
  await expect(tech.getByRole('textbox', { name: 'Terms' })).toBeDisabled()

  // Data-level: raw cost-bearing tables are denied; sanitized quote data remains available.
  const { data: authLink } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  const { createClient } = await import('@supabase/supabase-js')
  const techClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  await techClient.auth.verifyOtp({ token_hash: authLink.properties.hashed_token, type: 'magiclink' })
  expect((await techClient.from('catalog_items').select('data')).data).toEqual([])
  expect((await techClient.from('templates').select('data')).data).toEqual([])
  const safeCatalog = (await techClient.rpc('tech_catalog_rows', { p_org_id: team.orgId, p_since: null })).data
  const safeTemplates = (await techClient.rpc('tech_template_rows', { p_org_id: team.orgId, p_since: null })).data
  expect(safeCatalog?.length).toBeGreaterThan(0)
  expect(safeTemplates?.length).toBeGreaterThan(0)
  expect(JSON.stringify([safeCatalog, safeTemplates])).not.toContain('"cost"')

  // Removing access
  await page.goto('/team')
  await page.locator('.list-row', { hasText: 'Invited Tech' }).click()
  page.once('dialog', (d) => d.accept()) // "Remove Invited Tech's access?" → OK
  await page.getByRole('button', { name: 'Remove access' }).click()
  await expect.poll(async () => (await admin.from('members').select('active').eq('org_id', team.orgId).eq('user_id', m.user_id).single()).data?.active).toBe(false)
})

test('team routes refuse callers without a valid session', async ({ request, team }) => {
  const res = await request.post('/api/team/invite', { data: { orgId: team.orgId, email: 'x@example.com', role: 'tech' }, headers: { authorization: 'Bearer nope' } })
  expect(res.status()).toBe(401)
  const res2 = await request.patch('/api/team/member', { data: { orgId: team.orgId, userId: team.owner.id, role: 'tech' } })
  expect(res2.status()).toBe(401)
})
