import { test, expect, newQuote, dbQuote, pull, newDevice } from './fixtures'

test('a quote made on one device shows on another, and edits go both ways', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Two Devices')
  // Leave the quote in the app and let everything (customer link included) upload.
  await page.getByRole('link', { name: '‹ Quotes' }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBeTruthy()

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const phone = await newDevice(browser, team.statePath, use)
  await phone.goto('/')
  await expect(phone.locator('.qline', { hasText: 'Two Devices' })).toBeVisible()

  await phone.goto(`/q/${id}`)
  await phone.getByPlaceholder('Jane Smith').fill('Edited On Phone')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Edited On Phone')

  await expect(async () => {
    await pull(page)
    await expect(page.locator('.qline', { hasText: 'Edited On Phone' })).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 15_000 })
})

test('works offline and uploads when signal comes back', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Before Offline')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Before Offline')

  await context.setOffline(true)
  await page.getByPlaceholder('Jane Smith').fill('Typed In A Garage')
  await page.getByRole('link', { name: '‹ Quotes' }).click()
  await expect(page.locator('.qline', { hasText: 'Typed In A Garage' })).toBeVisible()
  await page.waitForTimeout(2000)
  expect((await dbQuote(team.orgId, id))?.customer_name).toBe('Before Offline') // nothing could upload

  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 15_000 }).toBe('Typed In A Garage')
})

// Phones don't always announce that signal is back. The app must recover on
// its own (retrying), not only when an "online" event happens to arrive.
test('recovers from losing signal without an "online" event', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Signal A')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Signal A')
  await context.setOffline(true)
  await page.getByPlaceholder('Jane Smith').fill('Signal B')
  await page.waitForTimeout(2500) // a sync attempt happens and fails while offline
  await context.setOffline(false) // no 'online' event dispatched by us
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 20_000 }).toBe('Signal B')
})

test('quote numbers never collide across devices', async ({ page, browser, team }, info) => {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const other = await newDevice(browser, team.statePath, use)
  // Both devices propose the same next number before either uploads.
  const [a, b] = await Promise.all([newQuote(page), newQuote(other)])
  await page.getByPlaceholder('Jane Smith').fill('Collide A')
  await other.getByPlaceholder('Jane Smith').fill('Collide B')
  await expect.poll(async () => [(await dbQuote(team.orgId, a))?.number, (await dbQuote(team.orgId, b))?.number].every(Boolean)).toBe(true)
  const na = (await dbQuote(team.orgId, a))!.number
  const nb = (await dbQuote(team.orgId, b))!.number
  expect(na).not.toBe(nb)
  // Each device ends up showing the number the server gave it.
  await expect(page.getByRole('heading', { name: `Quote #${na}` })).toBeVisible({ timeout: 10_000 })
  await expect(other.getByRole('heading', { name: `Quote #${nb}` })).toBeVisible({ timeout: 10_000 })
})
