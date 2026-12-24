import { test, expect, admin, coverCompany, signIn } from './fixtures'

test.describe('multi-company invite', () => {
  test.use({ signedIn: false })

  test('an invited user with an older company lands in the invited org and can switch', async ({ page, team }) => {
    test.setTimeout(90_000)
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const { data: org, error } = await admin.from('organizations')
      .insert({ name: `E2E invited ${stamp}`, settings: { businessName: `Invited ${stamp}`, onboardedAt: new Date().toISOString() } })
      .select('id, name')
      .single()
    if (error || !org) throw error ?? new Error('no org')
    await coverCompany(org.id)
    const { error: memberError } = await admin.from('members').insert({
      org_id: org.id,
      user_id: team.owner.id,
      role: 'admin',
      email: team.owner.email,
      active: true,
      display_name: 'Invited owner',
    })
    if (memberError) throw memberError

    try {
      await signIn(page, team.owner.email)
      await page.goto('/settings')
      await expect(page.getByTestId('company-switcher')).toBeVisible()

      await page.goto(`/login?email=${encodeURIComponent(team.owner.email)}&org=${encodeURIComponent(org.id)}`)
      await expect(page).toHaveURL('/')
      await page.goto('/settings')
      await expect(page.getByTestId('company-switcher')).toBeVisible()
      await expect(page.getByTestId(`company-switch-${org.id}`)).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByText(`E2E invited ${stamp}`).first()).toBeVisible()

      await page.getByTestId(`company-switch-${team.orgId}`).click()
      await expect(page.getByTestId(`company-switch-${team.orgId}`)).toHaveAttribute('aria-selected', 'true')
    } finally {
      await admin.from('organizations').delete().eq('id', org.id)
    }
  })
})
