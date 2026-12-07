// Two tabs share one origin's localStorage. Each used to keep its own copy of
// every collection and write the whole list, so one tab's save erased the
// other's. QA sandbox company only, via the shared throwaway-company fixtures.
import type { Page } from '@playwright/test'
import { test, expect, admin, newQuote, dbQuote } from './fixtures'

async function customerRow(orgId: string, id: string) {
  const { data } = await admin.from('customers').select('data, updated_at').eq('org_id', orgId).eq('id', id).maybeSingle()
  return data
}

const OFFLINE_ROUTE = '**/*'

/** Offline for this page only, so the other tab in the same context can still reach the server. */
async function setPageOffline(page: Page, offline: boolean) {
  await page.unroute(OFFLINE_ROUTE).catch(() => {})
  await page.evaluate((off) => {
    const w = window as unknown as { __qmOnLine?: boolean }
    try {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => w.__qmOnLine !== false })
    } catch { /* some engines keep onLine non-configurable; aborted fetches still fail the sync */ }
    w.__qmOnLine = !off
    window.dispatchEvent(new Event(off ? 'offline' : 'online'))
  }, offline)
  if (!offline) return
  await page.route(OFFLINE_ROUTE, (route) => {
    const url = route.request().url()
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url)) return route.continue()
    return route.abort('internetdisconnected')
  })
}

test('an offline edit survives a second tab and uploads after reconnect', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Offline Tab A')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Offline Tab A')

  const b = await context.newPage()
  await b.addInitScript((org: string) => {
    const orig = localStorage.setItem.bind(localStorage)
    const writes: string[] = []
    localStorage.setItem = (key: string, value: string) => {
      if (key.startsWith(`qm.${org}.`) && !key.endsWith('.leader') && !key.endsWith('.handoff')) writes.push(key)
      return orig(key, value)
    }
    ;(window as unknown as { __qmWrites?: string[] }).__qmWrites = writes
  }, team.orgId)
  await b.goto('/quotes')
  await expect(b.getByRole('alertdialog', { name: 'SquatchFlow is open in another tab' })).toBeVisible()
  // Opening B hides A and marks it suspect. Bring A back so the lock check
  // can clear that before the offline save.
  await page.bringToFront()
  // Taken before the visibility event, so a sync that finished during a poll
  // gap still counts. Comparing to a later read can miss that write.
  const shownAt = await page.evaluate(() => Date.now())
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  // Suspect stays set until the lock check finishes. That check starts a sync.
  // Wait until that sync records a time from this wake, then go offline.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __qmSuspect?: boolean }).__qmSuspect)).toBe(false)
  await expect.poll(() => page.evaluate((arg: { org: string, shownAt: number }) => {
    const at = localStorage.getItem(`qm.${arg.org}.sync.at`)
    return !!at && Date.parse(at) >= arg.shownAt
  }, { org: team.orgId, shownAt }), { timeout: 15_000 }).toBe(true)

  await setPageOffline(page, true)
  await page.locator('#q-note').fill('offline note from A')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/uploads when there's signal/)).toBeVisible({ timeout: 3_000 })
  console.log('two-tab save trace', await page.evaluate(() => (window as unknown as { __qmSaveTrace?: unknown }).__qmSaveTrace))
  // The holder's list landing in storage is the debounced save. The paused tab
  // shares that moment, so its spy must still be empty once the note is stored.
  await expect.poll(() => page.evaluate((org) => localStorage.getItem(`qm.${org}.quotes`) ?? '', team.orgId)).toContain('offline note from A')
  expect(await b.evaluate(() => (window as unknown as { __qmWrites?: string[] }).__qmWrites ?? [])).toEqual([])

  await setPageOffline(page, false)
  await page.reload()
  await expect.poll(() => page.evaluate((org) => localStorage.getItem(`qm.${org}.quotes`) ?? '', team.orgId)).toContain('offline note from A')
  await page.evaluate(() => dispatchEvent(new Event('online')))
  await b.evaluate(() => dispatchEvent(new Event('online')))
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note, { timeout: 20_000 }).toContain('offline note from A')
})

test.describe('a hung connection', () => {
  // A controlling service worker hides fetches from page.route and from
  // context.route (Playwright does not intercept worker-handled requests).
  // Blocking registration lets the route below stall the real Supabase fetch.
  // The page timer still runs, so the 2.5s Save cap can fire.
  test.use({ serviceWorkers: 'block' })
  test('a save says Uploading now. while requests hang', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Hung Net')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Hung Net')
  // Hold the API open. Do not abort it, and do not force navigator.onLine:
  // the toast has to appear while the sync run is still going, then the
  // same run uploads once the requests are allowed through.
  let hold = true
  const waiting: Array<() => void> = []
  // With a worker controlling the page, context.route never sees the fetch
  // (held count stays 0 and the call returns). serviceWorkers: 'block' on
  // this describe is what makes the stall real.
  await page.context().route('**/*', async (route) => {
    const url = route.request().url()
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(url)) return route.continue()
    if (hold) await new Promise<void>((resolve) => waiting.push(resolve))
    await route.continue()
  })
  await page.locator('#q-note').fill('hung save')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const browserName = page.context().browser()?.browserType().name()
  const timeout = browserName === 'webkit' ? 5_000 : 3_000
  try {
    await expect(page.getByText('Saved on this device. Uploading now.', { exact: true })).toBeVisible({ timeout })
  } finally {
    console.log('hung save trace', await page.evaluate(() => (window as unknown as { __qmSaveTrace?: unknown }).__qmSaveTrace))
  }
  expect(await page.evaluate((org) => localStorage.getItem(`qm.${org}.quotes`) ?? '', team.orgId)).toContain('hung save')
  hold = false
  for (const release of waiting) release()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note, { timeout: 20_000 }).toContain('hung save')
  })
})

test('an already-offline save shows the offline toast within 3s', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Already Offline')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Already Offline')
  await setPageOffline(page, true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  await page.locator('#q-note').fill('saved while offline')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/uploads when there's signal/)).toBeVisible({ timeout: 3_000 })
  console.log('one-tab save trace', await page.evaluate(() => (window as unknown as { __qmSaveTrace?: unknown }).__qmSaveTrace))
  expect(await page.evaluate((org) => localStorage.getItem(`qm.${org}.quotes`) ?? '', team.orgId)).toContain('saved while offline')
})

test('an online edit in the other tab survives the offline tab reconnecting and reloading', async ({ page, context, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Notes Race')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await customerRow(team.orgId, `c_${id}`))?.data.name).toBe('Notes Race')

  // DevTools "Offline" is per tab. The context flag would take the server away from B too.
  await setPageOffline(page, true)
  await page.locator('#q-note').fill('offline note from A')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText(/uploads when there's signal/)).toBeVisible()

  const b = await context.newPage()
  await b.goto(`/customers/c_${id}`)
  await expect(b.getByRole('alertdialog', { name: 'SquatchFlow is open in another tab' })).toBeVisible()
  // B cannot type the note until it is the writer. Taking over flushes A's quote first.
  await b.getByRole('button', { name: 'Use here' }).click()
  const notes = b.getByLabel(/Notes/)
  await expect(notes).toBeVisible()
  await notes.fill('gate code 2205')
  await b.getByRole('button', { name: 'Save', exact: true }).click()
  // Use here may still be pulling, so the toast is the full "Uploading now."
  // line rather than "Saved". Exact strings skip the hidden live-region node,
  // whose text is prefixed with "Notification". The Save button also reads
  // "Saved" once the click lands, so this stays on the toast.
  const toast = b.locator('.app-toast')
  await expect(toast.getByText('Saved', { exact: true }).or(toast.getByText('Saved on this device. Uploading now.', { exact: true }))).toBeVisible()
  await expect.poll(async () => (await customerRow(team.orgId, `c_${id}`))?.data.notes, { timeout: 15_000 }).toBe('gate code 2205')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note, { timeout: 15_000 }).toContain('offline note from A')

  await page.waitForTimeout(1200)
  const before = (await customerRow(team.orgId, `c_${id}`))!
  expect(before.data.notes).toBe('gate code 2205')

  // A comes back and reloads, the same moment QA saw it upload a blank customer.
  await setPageOffline(page, false)
  await page.reload()
  await page.waitForTimeout(3000)
  const after = (await customerRow(team.orgId, `c_${id}`))!
  expect(after.data.notes).toBe('gate code 2205')
  expect(after.updated_at).toBe(before.updated_at)
  expect((await dbQuote(team.orgId, id))?.data.note).toContain('offline note from A')
})

test('losing the fallback lock does not write over the new holder', async ({ page, context, team }) => {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'locks', { configurable: true, get: () => undefined })
  })
  await page.goto('/quotes')
  await expect(page.getByRole('heading', { name: 'Quotes' })).toBeVisible()
  // Let the first sync finish so a later save is this tab losing the lock, not startup.
  let last = ''
  await expect.poll(async () => {
    const cur = await page.evaluate((org) => localStorage.getItem(`qm.${org}.sync.at`), team.orgId)
    const stable = !!cur && cur === last
    last = cur ?? ''
    return stable
  }, { timeout: 15_000, intervals: [500] }).toBe(true)

  await page.evaluate(() => {
    const orig = localStorage.setItem.bind(localStorage)
    const writes: { key: string, t: number }[] = []
    localStorage.setItem = (key: string, value: string) => {
      if (/\.(quotes|customers|sync|settings)$/.test(key)) writes.push({ key, t: performance.now() })
      return orig(key, value)
    }
    ;(window as unknown as { __qmWrites?: { key: string, t: number }[] }).__qmWrites = writes
  })
  await page.evaluate((org) => {
    localStorage.setItem(`qm.${org}.leader`, JSON.stringify({ id: 'other-tab', ts: Date.now() }))
  }, team.orgId)

  await expect(page.getByRole('alertdialog', { name: 'SquatchFlow is open in another tab' })).toBeVisible({ timeout: 5_000 })
  const counts = await page.evaluate(() => {
    const lost = (window as unknown as { __qmLockLost?: number }).__qmLockLost ?? 0
    const writes = (window as unknown as { __qmWrites?: { key: string, t: number }[] }).__qmWrites ?? []
    const before = writes.filter((w) => !lost || w.t < lost).length
    const after = writes.filter((w) => lost && w.t >= lost).length
    console.log(`fallback-lock writes before=${before} after=${after} lostAt=${lost}`)
    return { before, after, lost }
  })
  expect(counts.lost).toBeGreaterThan(0)
  expect(counts.after).toBe(0)
})
