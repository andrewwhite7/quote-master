import { test, expect, admin, newQuote, dbQuote, pull, newDevice, skipServiceWorker } from './fixtures'

test('a quote made on one device shows on another, and edits go both ways', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Two Devices')
  // Leave the quote in the app and let everything (customer link included) upload.
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customerId).toBeTruthy()

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const phone = await newDevice(browser, team.statePath, use)
  await phone.goto('/quotes')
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
  await page.getByRole('link', { name: 'Quotes', exact: true }).click()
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

// Found Dec 1: a device last opened before warranties had their own field
// marked every template option without one as "edited" on startup, then
// uploaded its old templates over newer ones from the server.
test('an out-of-date device doesn’t overwrite newer templates when it opens', async ({ page, team }) => {
  const tpl = async () => (await admin.from('templates').select('data').eq('org_id', team.orgId).eq('id', 'tpl-openers').single()).data!.data
  const save = async (data: unknown) => { const r = await admin.from('templates').update({ data }).eq('org_id', team.orgId).eq('id', 'tpl-openers'); expect(r.error).toBeNull() }

  // 1. The server copy has no warranty field (as it was before warranties existed), and this device has it.
  const old = await tpl()
  await save({ ...old, options: old.options.map(({ warranty: _w, ...o }: { warranty?: string }) => o) })
  await page.goto('/pricebook?tab=templates')
  await expect(async () => {
    await pull(page)
    const local = await page.evaluate((org) => JSON.parse(localStorage.getItem(`qm.${org}.templates`) || '[]'), team.orgId)
    expect(local.find((t: { id: string }) => t.id === 'tpl-openers').options.every((o: object) => !('warranty' in o))).toBe(true)
  }).toPass({ timeout: 15_000 })

  // 2. Someone changes the template on another device.
  const cur = await tpl()
  await save({ ...cur, name: 'Openers (updated elsewhere)' })

  // 3. This device opens the app again. It should take the new version, not push its own.
  await page.reload()
  await expect(page.getByText('Openers (updated elsewhere)')).toBeVisible({ timeout: 15_000 })
  await page.waitForTimeout(2500)
  expect((await tpl()).name).toBe('Openers (updated elsewhere)')
  await save(old) // put the template back for the other tests on this team
})

test('an open quote doesn’t re-upload what it just downloaded', async ({ page, team }) => {
  // A pull rewrites the open quote in place. The editor used to stamp that as
  // an edit and upload the whole quote again, which could overwrite a newer
  // save from another device made in between (roles.spec, qty 3 -> 1).
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Echo Check')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Echo Check')
  // Let this device finish saving (the automatic title is a second upload):
  // a save still in flight would be a real edit racing the other device.
  // Settled = the server holds exactly the device's copy, twice in a row.
  const deviceCopy = () => page.evaluate(([org, qid]) =>
    JSON.parse(localStorage.getItem(`qm.${org}.quotes`) || '[]').find((x: { id: string }) => x.id === qid), [team.orgId, id])
  const sorted = (x: unknown): unknown => Array.isArray(x) ? x.map(sorted)
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)])) : x
  let seen = ''
  await expect.poll(async () => {
    const row = (await dbQuote(team.orgId, id))!
    const same = JSON.stringify(sorted({ ...row.data, id })) === JSON.stringify(sorted(await deviceCopy()))
    const settled = same && row.updated_at === seen
    seen = same ? row.updated_at : ''
    return settled
  }, { intervals: [1500], timeout: 20_000 }).toBe(true)
  const uploads: string[] = []
  page.on('request', (r) => {
    // Only this quote: after a sync the device may rightly link other quotes
    // (left by earlier tests on this team) to saved customers and upload those.
    if (r.method() === 'POST' && /rest\/v1\/quotes/.test(r.url()) && (r.postData() ?? '').includes(id)) uploads.push(r.postData()!)
  })

  const row = (await dbQuote(team.orgId, id))!
  const data = structuredClone(row.data)
  data.note = 'Changed on another device'
  data.updatedAt = new Date().toISOString()
  await admin.from('quotes').update({ data } as never).eq('org_id', team.orgId).eq('id', id)
  await pull(page)
  await expect(page.getByPlaceholder(/What I found today/)).toHaveValue('Changed on another device')
  await page.waitForTimeout(4000) // past the 1.2s upload debounce
  expect(uploads).toEqual([])
  expect((await dbQuote(team.orgId, id))!.data.updatedAt).toBe(data.updatedAt)

  // A real edit here still saves.
  await page.getByPlaceholder('Jane Smith').fill('Echo Check 2')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Echo Check 2')
  expect((await dbQuote(team.orgId, id))!.data.note).toBe('Changed on another device')
})

// Quotes carry a server revision: an upload based on an out-of-date copy is
// skipped, and the device puts its changes on top of the newer copy instead
// of replacing it. Changes to different fields from two devices both stay.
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

test('a save that lands during this device’s upload isn’t overwritten', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Race Check')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Race Check')
  await page.waitForTimeout(2500)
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
})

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
  await page.waitForTimeout(500)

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
