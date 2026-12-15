import { isolatedTest as test, expect } from './fixtures'

test('owner previews, imports and re-imports a Housecall Pro CSV', async ({ page }) => {
  const fixture = {
    name: 'fake-customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`ID,First Name,Last Name,Phone,Email,Legacy field
abc,Test,Aspen,2025550101,,x
abc,Test,Repeat,,,
def,Test,Birch,,birch@example.invalid,
,,,,,empty`),
  }
  for (const counts of ['2 new · 1 matched · 1 skipped', '0 new · 3 matched · 1 skipped']) {
    await page.goto('/settings')
    await page.getByLabel('Housecall Pro customers CSV').setInputFiles(fixture)
    await expect(page.getByText(counts)).toBeVisible()
    await expect(page.getByText(/repeats HCP ID abc/)).toBeVisible()
    await expect(page.getByText(/Unrecognized columns.*Legacy field/)).toBeVisible()
    await page.getByRole('button', { name: 'Confirm import' }).click()
    await page.getByRole('link', { name: 'View customers' }).click()
    for (const name of ['Test Aspen', 'Test Birch']) {
      await expect(page.getByText(name, { exact: true })).toBeVisible()
      await expect(page.getByText(name, { exact: true })).toHaveCount(1)
    }
    await expect(page.getByText('Test Repeat')).toHaveCount(0)
  }
})
