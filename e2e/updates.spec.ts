// Moving to a new deploy. A phone holding an old build must find out, and the
// update must actually load the new build (not the cached old app shell).
import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'

async function underOfflineCache(page: Page, path: string) {
  await page.goto(path)
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
}
const cachedEntries = (page: Page) => page.evaluate(async () => {
  let n = 0
  for (const k of await caches.keys()) n += (await (await caches.open(k)).keys()).length
  return n
})

test('/version.json opened directly shows the version file, not the app, even with the offline cache', async ({ page }) => {
  await underOfflineCache(page, '/login')
  await page.goto('/version.json')
  expect(JSON.parse(await page.locator('body').innerText())).toHaveProperty('id')
})

/** WebKit's controlling worker hides these fetches from page.route. Answer them in the page. */
async function webKitFetch(page: Page, decide: string) {
  if (page.context().browser()?.browserType().name() !== 'webkit') return
  await page.evaluate((mode) => {
    const orig = window.fetch.bind(window)
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/api/version') || url.includes('__v=')) {
        // Survives the reload, so a test can still see unpin=1 after WebKit
        // answers the fetch in the page (Playwright never sees that request).
        const seen = JSON.parse(sessionStorage.getItem('__qmVersionUrls') || '[]') as string[]
        seen.push(url)
        sessionStorage.setItem('__qmVersionUrls', JSON.stringify(seen))
        if (mode === 'down') return new Response('oops', { status: 500 })
        if (mode === 'newer-api') return new Response('{"id":"newer123"}', { status: 200, headers: { 'content-type': 'application/json' } })
        if (mode === 'html-newer' && url.includes('__v=')) {
          const res = await orig(input, init)
          const text = (await res.text()).replace(/appVersion:"[^"]+"/, 'appVersion:"newer456"')
          return new Response(text, { status: 200, headers: { 'content-type': 'text/html' } })
        }
        if (mode === 'html-newer') return new Response(JSON.stringify({ id: (window as unknown as { __cur: string }).__cur }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return orig(input, init)
    }
  }, decide)
}

test('Check for updates says so when it can’t reach the server, instead of "latest"', async ({ page }) => {
  await underOfflineCache(page, '/settings')
  await page.route('**/api/version*', (r) => r.fulfill({ status: 500, body: 'oops' }))
  await page.context().route(/\/\?__v=/, (r) => r.fulfill({ status: 500, body: 'oops' }))
  await webKitFetch(page, 'down')
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await expect(page.getByText('Couldn’t reach the server to check')).toBeVisible()
  await expect(page.getByText(/You have the latest version/)).toHaveCount(0)
})

test('Check for updates with the current build says latest', async ({ page }) => {
  await underOfflineCache(page, '/settings')
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await expect(page.getByText(/You have the latest version\. \(Server: \w+\)/)).toBeVisible()
})

test('an old build updates when the page says newer even if the API still says current (Muse’s case)', async ({ page }) => {
  await underOfflineCache(page, '/settings')
  const current = await page.evaluate(() => (window as unknown as { __NUXT__: { config: { public: { appVersion: string } } } }).__NUXT__.config.public.appVersion)
  await page.evaluate((id) => { (window as unknown as { __cur: string }).__cur = id }, current)
  await page.route('**/api/version*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: current }) }))
  await page.context().route(/\/\?__v=/, async (r) => {
    const res = await r.fetch()
    await r.fulfill({ response: res, body: (await res.text()).replace(/appVersion:"[^"]+"/, 'appVersion:"newer456"') })
  })
  await webKitFetch(page, 'html-newer')
  await page.evaluate(() => { (window as unknown as { __old: boolean }).__old = true })
  await Promise.all([
    page.waitForEvent('load'),
    page.getByRole('button', { name: 'Check for updates' }).click(),
  ])
  expect(await page.evaluate(() => (window as unknown as { __old?: boolean }).__old)).toBeUndefined()
})

test('the update check asks the server, which never lets a cache answer', async ({ request }) => {
  const r = await request.get('/api/version')
  expect(r.headers()['cache-control']).toContain('no-store')
  expect((await r.json()).id).toBeTruthy()
  // A plain check must not unpin the session. Clearing __vdpl while the old
  // build is still on screen would send its chunks to the new deploy.
  expect(r.headers()['set-cookie'] ?? '').not.toMatch(/__vdpl/i)
})

test('the skew cookie is cleared only when an update is applied', async ({ request }) => {
  const plain = await request.get('/api/version?t=1&dpl=')
  expect(plain.headers()['set-cookie'] ?? '').not.toMatch(/__vdpl/i)
  const unpin = await request.get('/api/version?t=1&dpl=&unpin=1')
  const cookie = unpin.headers()['set-cookie'] ?? ''
  expect(cookie).toContain('__vdpl=')
  expect(cookie.toLowerCase()).toContain('max-age=0')
})

test('Check for updates on an old build drops the cached app and reloads', async ({ page }) => {
  await underOfflineCache(page, '/settings')
  const before = await cachedEntries(page)
  expect(before).toBeGreaterThan(5) // the pre-cached app
  await page.route('**/api/version*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"id":"newer123"}' }))
  const versionUrls: string[] = []
  page.on('request', (r) => { if (r.url().includes('/api/version')) versionUrls.push(r.url()) })
  await webKitFetch(page, 'newer-api')
  await page.evaluate(() => { (window as unknown as { __old: boolean }).__old = true })
  await Promise.all([
    page.waitForURL((url) => url.searchParams.has('_v')),
    page.getByRole('button', { name: 'Check for updates' }).click(),
  ])
  expect(await page.evaluate(() => (window as unknown as { __old?: boolean }).__old)).toBeUndefined()
  // The reload is a real page load (cache-busted), not the worker re-serving
  // the shell it already had. The old pre-cache is gone; the new one may
  // already have been rebuilt, so the count must not grow.
  const inPage = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__qmVersionUrls') || '[]') as string[])
  expect([...versionUrls, ...inPage].some((u) => new URL(u, 'http://localhost').searchParams.get('unpin') === '1')).toBe(true)
  expect(new URL(page.url()).searchParams.has('_v')).toBe(true)
  expect(await cachedEntries(page)).toBeLessThanOrEqual(before)
})

// Vercel's skew protection pins a browser to the deployment it last loaded
// (a __vdpl cookie), so an old build asking "what's deployed?" was answered
// by itself. Both version requests must ask for the newest deployment.
test('the update check asks for the newest deployment, not the one this browser is pinned to', async ({ page }) => {
  await page.goto('/settings')
  const seen: string[] = []
  page.on('request', (r) => { if (/\/api\/version\?|\/\?__v=/.test(r.url())) seen.push(r.url()) })
  await page.getByRole('button', { name: 'Check for updates' }).click()
  await expect.poll(() => seen.length).toBeGreaterThanOrEqual(2)
  for (const u of seen) expect(new URL(u).searchParams.has('dpl')).toBe(true)
})
