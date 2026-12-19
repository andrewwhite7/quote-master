// Opt-in, read-only checks against the QA Sandbox after CI is green.
import { test, expect } from '@playwright/test'

test('templates list and editor fit and use one control per value', async ({ page }) => {
  const passphrase = process.env.QA_SANDBOX_PASSPHRASE
  test.skip(!passphrase, 'Set QA_SANDBOX_PASSPHRASE to check the QA Sandbox')

  await page.goto('https://dev.squatchflow.com/qa-login')
  await page.getByLabel('QA passphrase').fill(passphrase!)
  await page.getByRole('button', { name: 'Sign in as QA' }).click()
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()

  for (const width of [375, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await page.goto('https://dev.squatchflow.com/pricebook?tab=templates')
    const template = page.locator('.template-row').first()
    await expect(template).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    await template.click()
    const card = page.locator('.opt-ed').first()
    await expect(card).toBeVisible()
    await card.locator('.summary').click()
    for (const [group, placeholder] of [['Tier', 'or type your own'], ['Warranty', 'e.g. 5-year spring warranty']]) {
      const presets = card.getByRole('group', { name: group })
      if (await presets.isVisible()) {
        await expect(card.getByPlaceholder(placeholder!)).toHaveCount(0)
        await presets.getByRole('button', { name: 'Custom…' }).click()
      }
      await expect(card.getByPlaceholder(placeholder!)).toBeVisible()
      await expect(presets).toHaveCount(0)
    }
    expect(await card.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
  }
})
