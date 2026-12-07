import { test, expect, newQuote, dbQuote } from './fixtures'

test('works offline and uploads when signal comes back', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Before Offline')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Before Offline')

  await context.setOffline(true)
  await page.getByPlaceholder('Jane Smith').fill('Typed In A Garage')
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect(page.locator('.qline', { hasText: 'Typed In A Garage' })).toBeVisible()
  // Stay offline long enough for a sync attempt. The saved name must not change.
  const offlineAt = Date.now()
  await expect.poll(async () => {
    const name = (await dbQuote(team.orgId, id))?.customer_name
    if (name !== 'Before Offline') return 'uploaded'
    return Date.now() - offlineAt >= 1500 ? 'held' : 'waiting'
  }, { timeout: 5_000, intervals: [300] }).toBe('held')

  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 15_000 }).toBe('Typed In A Garage')
})
