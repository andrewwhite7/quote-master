// Shared setup for every end-to-end test.
//
// Auth is once per worker, not once per test. Each worker gets its own
// throwaway company on the dev project, signs in through the login screen,
// and reuses that storageState. A single setup-project login would put every
// parallel test on one company (Paid this month, quote numbers, and jobs
// would race). Tests that sign in as someone else do that on purpose.
// The company and its accounts are deleted when the worker finishes.
// Sign-in emails are never sent: the "send code" request is answered by the
// test, and the real code comes from Supabase's admin API.
// The qa-login spec uses its own throwaway QA company and user per run, made
// in e2e/qa-account.setup.ts. No test uses the shared QA Sandbox company.
// Never production.
import { test as base, expect, type Browser, type BrowserContext, type Page, type WorkerInfo } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { idbRows } from './localData'
import { mkdirSync, rmSync } from 'node:fs'
import { billingTableRequired, isMissingBillingTable, missingBillingTableMessage } from './billingTable'

export const admin: SupabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
})

/**
 * Throwaway companies must stay in the app. The billing migration marks only
 * companies that already existed as covered; a company created by a test
 * would otherwise hit the paywall. Missing table (migration not applied yet)
 * is ignored — the app then treats a failed billing read as open.
 */
export async function coverCompany(orgId: string) {
  const { error } = await admin.from('company_billing').upsert({ org_id: orgId, comped: true }, { onConflict: 'org_id' })
  if (!error) return
  if (isMissingBillingTable(error)) {
    if (billingTableRequired()) throw new Error(missingBillingTableMessage())
    return
  }
  throw error
}

export interface Team {
  orgId: string
  owner: { id: string, email: string }
  statePath: string
  /** Extra accounts made during tests, deleted with the company. */
  users: string[]
}

/**
 * Stop the production service worker from registering on this page.
 * On WebKit a controlling worker hides fetches from page.route, so a stub
 * never runs. Call this before the first navigation. Offline and update
 * tests use other pages and still get the real worker.
 */
export async function skipServiceWorker(page: Page) {
  await page.addInitScript(() => {
    const sw = navigator.serviceWorker
    if (!sw) return
    sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  })
}

/**
 * Answer the "email me a code" call without sending an email.
 * The reply echoes back whatever the browser asked permission for. WebKit
 * (iPad/iPhone) does not treat `Access-Control-Allow-Headers: *` as covering
 * `authorization`, so a wildcard reply makes it block the request and the
 * login screen never reaches the code step. Registration is skipped here so
 * every caller gets it, before that caller navigates.
 */
export async function stubCodeEmail(page: Page) {
  await skipServiceWorker(page)
  await page.route('**/auth/v1/otp**', (route) => {
    const req = route.request()
    const origin = req.headers()['origin']
    // Name the headers Supabase actually sends (including its API version).
    // A fulfilled 204 drops those CORS headers on WebKit, so the preflight is 200.
    const asked = req.headers()['access-control-request-headers']
    const headers: Record<string, string> = {
      'Access-Control-Allow-Origin': origin || '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': asked || 'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin',
    }
    if (origin) headers['Access-Control-Allow-Credentials'] = 'true'
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers, body: '' })
    return route.fulfill({ status: 200, contentType: 'application/json', headers, body: '{}' })
  })
}

/** The sign-in code field, found by its label (waits for the code step to show). */
export function codeField(page: Page) {
  return page.getByLabel('Code', { exact: true })
}

/**
 * Enter a whole sign-in code and submit it.
 * Pasting the code is supposed to submit on its own. On WebKit that paste is
 * not one change, so the watcher never runs and the page stays on the code
 * step. Typing it and pressing Sign in is the path both browsers finish.
 */
export async function submitCode(page: Page, code: string) {
  const field = codeField(page)
  await expect(field).toBeVisible({ timeout: 15_000 })
  await field.pressSequentially(code)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

/** Sundays ask before a job is scheduled. Confirm that when the sheet is up. */
export async function confirmClosedDay(page: Page) {
  const closedDay = page.getByRole('alertdialog').getByRole('button', { name: /anyway$/ })
  if (await closedDay.waitFor({ state: 'visible', timeout: 1500 }).then(() => true, () => false)) await closedDay.click()
}

/**
 * Password for throwaway users created here. Not a real account password.
 * Setup sign-in uses it so the suite does not spend the dev project's
 * /auth/v1/verify budget (30 requests per 5 minutes per IP). Email-code and
 * QA magic-link tests still verify for real.
 */
export const E2E_PASSWORD = 'e2e-password-not-real'

function anonKey() {
  const key = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_KEY
  if (!key) throw new Error('Missing SUPABASE_ANON_KEY')
  return key
}

function rateLimited(message: string) {
  return /rate limit|too many requests|too many tries/i.test(message)
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function atUrl(current: string, expected: string | RegExp) {
  if (expected instanceof RegExp) return expected.test(current)
  const got = new URL(current)
  const want = new URL(expected, got.origin)
  return got.pathname === want.pathname && got.search === want.search
}

/**
 * A real user session for API calls. Password grant (/token, 150 per 5 minutes)
 * instead of verifyOtp, which shares the 30-per-5-minutes verify limit with
 * every browser sign-in from this runner.
 */
export async function userClient(email: string) {
  const db = createClient(process.env.SUPABASE_URL!, anonKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  let last = 'Could not sign in.'
  for (let attempt = 0; attempt < 6; attempt++) {
    const { error } = await db.auth.signInWithPassword({ email, password: E2E_PASSWORD })
    if (!error) {
      const token = (await db.auth.getSession()).data.session?.access_token
      if (!token) throw new Error('no session')
      return { db, token }
    }
    last = error.message
    if (!rateLimited(error.message) || attempt === 5) throw error
    await sleep(2_000 * (attempt + 1) + Math.floor(Math.random() * 400))
  }
  throw new Error(last)
}

/**
 * Sign in through the login screen and land on `url` (Today, unless a paywall).
 * Same membership check as an email code (finishSignIn). The password keeps
 * worker setup off /verify so a later QA or email-code sign-in is not refused
 * with "Request rate limit reached" and left on /login.
 */
export async function signIn(page: Page, email: string, url: string | RegExp = '/') {
  await skipServiceWorker(page)
  await page.goto('/login')
  await page.getByRole('button', { name: 'Have a password?' }).click()
  await page.getByLabel('Work email').fill(email)
  await page.getByLabel('Password').fill(E2E_PASSWORD)
  for (let attempt = 0; attempt < 6; attempt++) {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    const deadline = Date.now() + 20_000
    let limited = false
    while (Date.now() < deadline) {
      if (atUrl(page.url(), url)) return
      // count() does not wait. textContent() would block until an alert exists.
      const alert = page.getByRole('alert')
      if (await alert.count()) {
        const alertText = (await alert.first().textContent()) || ''
        if (rateLimited(alertText)) { limited = true; break }
      }
      await sleep(200)
    }
    if (!limited || attempt === 5) break
    await sleep(2_000 * (attempt + 1) + Math.floor(Math.random() * 400))
  }
  await expect(page).toHaveURL(url)
}

export async function createUser(team: Team, role: 'owner' | 'admin' | 'tech', label: string) {
  const email = `e2e-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`
  const { data, error } = await admin.auth.admin.createUser({ email, password: E2E_PASSWORD, email_confirm: true })
  if (error) throw error
  team.users.push(data.user.id)
  if (team.orgId) {
    const { error: e } = await admin.from('members').insert({ org_id: team.orgId, user_id: data.user.id, role, email })
    if (e) throw e
  }
  return { id: data.user.id, email }
}

/** A second "device" signed in as the same person (fresh browser, own storage). */
export async function newDevice(browser: Browser, statePath: string, use: Record<string, unknown>) {
  const ctx = await browser.newContext({ ...use, storageState: statePath })
  devices.push(ctx)
  return ctx.newPage()
}
// Closed when the test ends: a device left open keeps syncing on the worker's
// team and can change the next test's quotes (e.g. linking customers).
const devices: BrowserContext[] = []

async function provideTeam({ browser }: { browser: Browser }, use: (team: Team) => Promise<void>, info: WorkerInfo) {
  const { data: org, error } = await admin.from('organizations')
    .insert({ name: `E2E worker ${info.workerIndex} ${Date.now()}` }).select().single()
  if (error) throw error
  await coverCompany(org.id)
  const team: Team = { orgId: org.id, owner: { id: '', email: '' }, statePath: '', users: [] }
  team.owner = await createUser(team, 'owner', `owner-w${info.workerIndex}`)

  // Capture a signed-in device for this company.
  mkdirSync('e2e/.auth', { recursive: true })
  team.statePath = `e2e/.auth/team-${team.orgId}.json`
  const { defaultBrowserType: _b, ...contextOptions } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext(contextOptions)
  const page = await ctx.newPage()
  await signIn(page, team.owner.email)
  // First sign-in seeds the pricebook; wait until it's uploaded.
  await expect.poll(async () => (await admin.from('templates').select('id').eq('org_id', team.orgId)).data?.length, { timeout: 20_000 }).toBe(3)
  // Wait for the app to record that sync finished (Settings shows "All synced").
  await page.goto('/settings')
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })
  // Saved like a phone going to the background, so the snapshot is complete.
  // The lists live in IndexedDB now (#208), so give the queued commit a moment to land.
  await page.evaluate(async () => {
    dispatchEvent(new Event('pagehide'))
    await new Promise((resolve) => setTimeout(resolve, 500))
  })
  // indexedDB: true carries the lists too. localStorage alone would hand a new
  // device the `.idb` marker with no data behind it.
  await ctx.storageState({ path: team.statePath, indexedDB: true })
  await ctx.close()

  await use(team)
  rmSync(team.statePath, { force: true })

  // Signed PDFs live in storage, which the database cascade doesn't reach.
  const { data: pdfs } = await admin.storage.from('agreements').list(team.orgId, { limit: 1000 })
  if (pdfs?.length) await admin.storage.from('agreements').remove(pdfs.map((f) => `${team.orgId}/${f.name}`))
  const { data: logos } = await admin.storage.from('logos').list(team.orgId, { limit: 1000 })
  if (logos?.length) await admin.storage.from('logos').remove(logos.map((f) => `${team.orgId}/${f.name}`))
  await admin.from('organizations').delete().eq('id', team.orgId) // cascades to all its data
  for (const id of team.users) await admin.auth.admin.deleteUser(id)
}

export const test = base.extend<{ team: Team, signedIn: boolean }, { workerTeam: Team }>({
  /** test.use({ signedIn: false }) to start on a fresh, signed-out device. */
  signedIn: [true, { option: true }],

  workerTeam: [provideTeam, { scope: 'worker', timeout: 60_000 }],

  team: async ({ workerTeam }, use) => {
    await use(workerTeam)
    await Promise.all(devices.splice(0).map((d) => d.close().catch(() => {})))
  },
  storageState: async ({ workerTeam, signedIn }, use) => use(signedIn ? workerTeam.statePath : { cookies: [], origins: [] }),
})

// Warranty generation reconciles every job on the device. Start each case
// with an empty register and matching credentials, even on a reused worker.
export const isolatedTest = test.extend({
  team: [provideTeam, { timeout: 60_000 }],
  storageState: async ({ team, signedIn }, use) => use(signedIn ? team.statePath : { cookies: [], origins: [] }),
})

export { expect }

/**
 * Keep reading `read` until `ms` has passed. Fails as soon as the value changes.
 * Use this where a fixed sleep was only there to prove nothing else happened.
 */
export async function holds<T>(read: () => Promise<T>, expected: T, ms: number) {
  const started = Date.now()
  await expect.poll(async () => {
    const got = await read()
    if (got !== expected) return 'changed'
    return Date.now() - started >= ms ? 'held' : 'waiting'
  }, { timeout: ms + 5_000, intervals: [200] }).toBe('held')
}

// ------------------------------------------------------------------ helpers

/** Start a quote from the first template. Returns its id. */
export async function newQuote(page: Page) {
  await page.goto('/quotes')
  await page.getByRole('button', { name: 'New quote', exact: true }).first().click()
  await page.locator('.tpl', { hasText: 'Spring Replacement' }).click()
  await page.getByRole('button', { name: 'Create quote' }).click()
  await expect(page).toHaveURL(/\/q\/.+/)
  return page.url().split('/q/')[1]!
}

/** A quote row as the database has it. */
export async function dbQuote(orgId: string, id: string) {
  const { data } = await admin.from('quotes').select('*').eq('org_id', orgId).eq('id', id).maybeSingle()
  return data
}

/**
 * Swipe a row left with a finger (touch-type pointer events, like an iPad).
 * fraction = how far across the row, 0–1.
 */
export async function swipeLeft(page: Page, row: import('@playwright/test').Locator, fraction: number) {
  const box = (await row.boundingBox())!
  const y = box.y + box.height / 2
  const startX = box.x + box.width - 20
  const ev = (type: string, x: number) => row.dispatchEvent(type, { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: x, clientY: y, bubbles: true, button: 0 })
  await ev('pointerdown', startX)
  for (let i = 1; i <= 8; i++) await ev('pointermove', startX - (box.width * fraction * i) / 8)
  await ev('pointerup', startX - box.width * fraction)
}

/** Add a customer on the server (like a teammate did) and wait until this device has it. */
export async function serverCustomer(page: Page, orgId: string, c: { name: string, phone?: string, email?: string, address?: string }) {
  const id = `t-${c.name}`
  await admin.from('customers').insert({ org_id: orgId, id, data: { id, phone: '', email: '', address: '', notes: '', createdAt: new Date().toISOString(), ...c } })
  await page.goto('/customers')
  await expect(async () => {
    await pull(page)
    await expect(page.locator('.cline', { hasText: c.name })).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })
  return id
}

/** Bring this page's data up to date with the server (what returning to the app does). */
export async function pull(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
}

// ------------------------------------------------------------------ customer links

/** Open Send and capture the link the Share button would send. */
export async function sendLink(page: Page) {
  // Quote saves debounce 250ms. Reloading immediately after a name fill can
  // drop the name, and Confirm Approval then stays disabled.
  const nameField = page.getByPlaceholder('Jane Smith')
  if (await nameField.count()) {
    const typed = (await nameField.inputValue()).trim()
    if (typed) {
      await expect.poll(async () => {
        const rows = await idbRows(page)
        if (Object.entries(rows).some(([k, v]) => k.endsWith('.quotes') && v.includes(typed))) return true
        return page.evaluate((n) => Object.keys(localStorage).some((k) => k.endsWith('.quotes') && (localStorage.getItem(k) || '').includes(n)), typed)
      }, { timeout: 10_000 }).toBe(true)
    }
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: async (d: ShareData) => { (window as unknown as { __shared: ShareData }).__shared = d }, configurable: true })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /Share or copy link/ }).click()
  const handle = await page.waitForFunction(() => (window as unknown as { __shared?: ShareData }).__shared?.url)
  return await handle.jsonValue() as string
}

export async function customerPhone(browser: Browser, use: Record<string, unknown>) {
  // A stranger's phone: no account, no saved data.
  return (await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })).newPage()
}

export async function signAndApprove(page: Page, option = 'High-Cycle') {
  // Links open on the side-by-side view; the in-person walkthrough needs a tap first.
  const choose = page.getByRole('button', { name: 'Choose an option' })
  await expect(choose.or(page.getByRole('button', { name: /See all|Compare all/ })).first()).toBeVisible()
  if (!(await choose.isVisible())) await page.getByRole('button', { name: /See all|Compare all/ }).click()
  await expect(choose).toBeDisabled() // nothing is picked for the customer
  await expect(page.getByText('Your choice')).toHaveCount(0)
  await page.locator('article.opt', { has: page.getByRole('heading', { name: option, exact: true }) }).click()
  await page.getByRole('button', { name: /Approve & Sign/ }).click()
  const approve = page.getByRole('button', { name: 'Confirm Approval' })
  await expect(approve).toBeDisabled() // no signature, no consent yet
  const pad = page.locator('canvas.sig')
  const b = (await pad.boundingBox())!
  await page.mouse.move(b.x + 20, b.y + 40)
  await page.mouse.down()
  await page.mouse.move(b.x + 180, b.y + 100, { steps: 8 })
  await page.mouse.up()
  await expect(approve).toBeDisabled() // still needs consent
  await page.locator('.consent input').check()
  await approve.click()
}
