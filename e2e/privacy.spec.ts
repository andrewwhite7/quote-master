// The SMS privacy page must be readable signed out: carriers check it during
// A2P registration, and customers may open it from a text.
import { test, expect } from './fixtures'
test.use({ signedIn: false })

test('SMS privacy policy is public and has the opt-out wording', async ({ page }) => {
  await page.goto('/sms-privacy')
  await expect(page).toHaveURL(/\/sms-privacy$/)
  await expect(page).toHaveTitle(/SMS Privacy Policy · TrueSafe Garage Door Repair/)
  await expect(page.getByRole('heading', { name: 'SMS Privacy Policy' })).toBeVisible()
  await expect(page.getByText('Message and data rates may apply.')).toBeVisible()
  await expect(page.getByText('Reply STOP at any time to opt out of text messages.')).toBeVisible()
  await expect(page.getByText('Mobile information will not be shared with third parties or affiliates for marketing or promotional purposes.')).toBeVisible()
  await expect(page.getByRole('link', { name: '(469) 238-1831' })).toHaveAttribute('href', 'tel:+14692381831')
  await expect(page.getByRole('link', { name: 'truesafegaragedoors@gmail.com' })).toHaveAttribute('href', 'mailto:truesafegaragedoors@gmail.com')
  await expect(page.getByRole('navigation')).toHaveCount(0) // no app tabs
})

test('general privacy policy is public and links to the SMS policy', async ({ page }) => {
  await page.goto('/privacy')
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page).toHaveTitle(/Privacy Policy · SquatchFlow/)
  await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible()
  await expect(page.getByText('SquatchFlow does not store card numbers.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'SMS Privacy Policy' })).toHaveAttribute('href', '/sms-privacy')
})
