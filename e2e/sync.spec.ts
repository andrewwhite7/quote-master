import { test, expect, admin, newQuote, dbQuote, pull, newDevice, skipServiceWorker, holds } from './fixtures'
import { idbRows } from './localData'


test('works offline and uploads when signal comes back', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Before Offline')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Before Offline')

  await context.setOffline(true)
  await page.getByPlaceholder('Jane Smith').fill('Typed In A Garage')
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect(page.locator('.qline', { hasText: 'Typed In A Garage' })).toBeVisible()
  await holds(async () => (await dbQuote(team.orgId, id))?.customer_name, 'Before Offline', 1_500)

  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 15_000 }).toBe('Typed In A Garage')
})

// Phones don't always announce that signal is back. The app must recover on
// its own (retrying), not only when an "online" event happens to arrive.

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

// Found Dec 1: a device last opened before warranties had their own field
// marked every template option without one as "edited" on startup, then
// uploaded its old templates over newer ones from the server.

test('two devices editing the same quote keep both edits', async ({ page, browser, team }, info) => {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Two Edits')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Two Edits')

  const other = await newDevice(browser, team.statePath, use)
  await other.goto(`/q/${id}`)
  await expect(other.getByPlaceholder('Jane Smith')).toHaveValue('Two Edits')
  // The other device edits the phone with no signal...
  await other.context().setOffline(true)
  await other.getByPlaceholder('469-555-0100').fill('214-555-0199')
  // ...while this one saves a note.
  await page.getByPlaceholder(/What I found today/).fill('Note from the office')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('Note from the office')
  // Signal back: its upload must not wipe the note.
  await other.context().setOffline(false)
  await other.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.phone, { timeout: 20_000 }).toBe('214-555-0199')
  expect((await dbQuote(team.orgId, id))!.data.note).toBe('Note from the office')
  await expect(other.getByPlaceholder(/What I found today/)).toHaveValue('Note from the office')
  await pull(page)
  await expect(page.getByPlaceholder('469-555-0100')).toHaveValue('214-555-0199')
})


async function saveDuringUploadIsKept(page: Parameters<typeof newQuote>[0], team: { orgId: string }) {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Race Check')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Race Check')
  await holds(async () => (await dbQuote(team.orgId, id))?.customer_name, 'Race Check', 1_200)
  // A controlling worker hides this cross-origin upload from page.route on
  // WebKit, so the route never sees the save and the race flag stays false.
  await skipServiceWorker(page)
  await page.evaluate(async () => {
    const regs = await navigator.serviceWorker?.getRegistrations() ?? []
    await Promise.all(regs.map((r) => r.unregister()))
  })
  await page.reload()
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Race Check')
  // The merge base is saved with the sync log, so the reload kept it. Let the
  // app settle on the server copy before the race is set up.
  await page.waitForTimeout(2500)
  // The next upload of this quote waits until another device has saved a
  // change to it, then goes out based on the copy from before that change.
  let raced = false
  await page.route(/rest\/v1\/quotes/, async (route) => {
    if (!raced && route.request().method() === 'POST' && (route.request().postData() ?? '').includes(id)) {
      raced = true
      const row = (await dbQuote(team.orgId, id))!
      await admin.from('quotes').update({ data: { ...row.data, note: 'Saved on the other device' } } as never).eq('org_id', team.orgId).eq('id', id)
    }
    await route.continue()
  })
  await page.getByPlaceholder('469-555-0100').fill('972-555-0111')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.phone, { timeout: 20_000 }).toBe('972-555-0111')
  expect(raced).toBe(true)
  expect((await dbQuote(team.orgId, id))!.data.note).toBe('Saved on the other device')
  await expect(page.getByPlaceholder(/What I found today/)).toHaveValue('Saved on the other device')
}

test('a save that lands during this device’s upload isn’t overwritten', async ({ page, team }) => {
  await saveDuringUploadIsKept(page, team)
})

for (const tag of ['@iphone', '@ipad'] as const) {
  test(`a save that lands during this device’s upload isn’t overwritten ${tag}`, { tag }, async ({ page, team }) => {
    await saveDuringUploadIsKept(page, team)
  })
}

test('an edit made before an app restart still merges with another device’s edit', async ({ page, browser, team }, info) => {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Restart Merge')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Restart Merge')
  await page.waitForTimeout(2500)

  // Device A edits with no signal, then the app is closed and reopened.
  await skipServiceWorker(page)
  await page.context().setOffline(true)
  await page.getByPlaceholder('469-555-0100').fill('214-555-0123')
  // The debounced save has landed once the phone is in storage (IndexedDB since #208).
  await expect.poll(async () => Object.values(await idbRows(page)).some((v) => v.includes('214-555-0123'))).toBe(true)

  // Device B saves a different field of the same quote meanwhile.
  const other = await newDevice(browser, team.statePath, use)
  await other.goto(`/q/${id}`)
  await expect(other.getByPlaceholder('Jane Smith')).toHaveValue('Restart Merge')
  await other.getByPlaceholder(/What I found today/).fill('Note from device B')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('Note from device B')

  // Restart A (the page is reloaded with no memory), then signal returns.
  await page.context().setOffline(false)
  await page.reload()
  await expect(page.getByPlaceholder('469-555-0100')).toHaveValue('214-555-0123')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.phone, { timeout: 20_000 }).toBe('214-555-0123')
  expect((await dbQuote(team.orgId, id))!.data.note).toBe('Note from device B')
  await expect(page.getByPlaceholder(/What I found today/)).toHaveValue('Note from device B')
})
