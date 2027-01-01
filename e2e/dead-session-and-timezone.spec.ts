// Browser coverage for the cases QA could not drive by hand on #614:
// a dead refresh token in two tabs, a different company signing in on the
// same device, and timestamps that must stay on America/Chicago when the
// browser clock is in another zone.
import type { Browser, BrowserContext, Cookie, Page, TestInfo } from '@playwright/test'
import { formatCompanyEventTime } from '../shared/utils/companyTime'
import { DEAD_SESSION_MESSAGE } from '../app/utils/deadSession'
import {
  isolatedTest as test,
  expect,
  admin,
  coverCompany,
  signIn,
  newQuote,
  dbQuote,
  holds,
  E2E_PASSWORD,
} from './fixtures'

import { idbRows } from './localData'

const FINISH = '2026-12-31T19:05:00.000Z'
const rand = () => Math.random().toString(36).slice(2, 8)

function isRefreshUrl(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.pathname.includes('/auth/v1/token') && parsed.searchParams.get('grant_type') === 'refresh_token'
  } catch {
    return false
  }
}

function decodeSessionCookie(raw: string) {
  let value = raw
  try { value = decodeURIComponent(raw) } catch { /* already decoded */ }
  if (value.startsWith('base64-')) value = Buffer.from(value.slice('base64-'.length), 'base64url').toString('utf8')
  return JSON.parse(value) as { access_token: string, refresh_token: string, expires_at?: number, expires_in?: number }
}

function encodeSessionCookie(session: unknown, prefixed: boolean) {
  const json = JSON.stringify(session)
  return prefixed ? `base64-${Buffer.from(json, 'utf8').toString('base64url')}` : json
}

function authCookieKey(cookies: Cookie[]) {
  const hit = cookies.find((c) => /^sb-[a-z0-9]+-auth-token(?:\.(?:0|[1-9][0-9]*))?$/.test(c.name))
  if (!hit) throw new Error('No Supabase auth cookie on this device.')
  return hit.name.replace(/\.(?:0|[1-9][0-9]*)$/, '')
}

async function readAuthSession(context: BrowserContext) {
  const cookies = await context.cookies()
  const key = authCookieKey(cookies)
  const whole = cookies.find((c) => c.name === key)
  let raw = whole?.value ?? ''
  if (!raw) {
    const chunks: string[] = []
    for (let i = 0; ; i++) {
      const chunk = cookies.find((c) => c.name === `${key}.${i}`)
      if (!chunk) break
      chunks.push(chunk.value)
    }
    raw = chunks.join('')
  }
  if (!raw) throw new Error('Supabase auth cookie was empty.')
  return { key, session: decodeSessionCookie(raw), prefixed: raw.startsWith('base64-') || decodeURIComponent(raw).startsWith('base64-'), sample: cookies.find((c) => c.name === key || c.name === `${key}.0`)! }
}

/** Make the saved access token look expired so the next load must refresh. */
async function expireSavedSession(context: BrowserContext) {
  const { key, session, prefixed, sample } = await readAuthSession(context)
  session.expires_at = Math.floor(Date.now() / 1000) - 120
  session.expires_in = 0
  const value = encodeSessionCookie(session, prefixed)
  await context.clearCookies({ name: new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.|$)`) })
  const encoded = encodeURIComponent(value)
  const pieces = encoded.length <= 3180
    ? [{ name: key, value }]
    : value.match(/.{1,3000}/g)!.map((piece, i) => ({ name: `${key}.${i}`, value: piece }))
  await context.addCookies(pieces.map((piece) => ({
    ...piece,
    domain: sample.domain,
    path: sample.path,
    expires: sample.expires,
    httpOnly: sample.httpOnly,
    secure: sample.secure,
    sameSite: sample.sameSite,
  })))
}

async function quotesContain(page: Page, text: string) {
  const rows = await idbRows(page)
  if (Object.entries(rows).some(([k, v]) => k.endsWith('.quotes') && v.includes(text))) return true
  return page.evaluate((needle) => Object.keys(localStorage).some((k) => k.endsWith('.quotes') && (localStorage.getItem(k) || '').includes(needle)), text)
}

async function openPausedTab(context: BrowserContext, holder: Page) {
  const second = await context.newPage()
  await second.goto('/quotes')
  // The second tab pauses so it does not overwrite the first. The session is still live.
  await expect(second.getByRole('heading', { name: 'SquatchFlow is open in another tab' })).toBeVisible({ timeout: 20_000 })
  // A reload of the holder drops the company lock, and the waiting tab takes it.
  // The edit has to stay on the tab that still holds the lock.
  await expect(holder.getByRole('heading', { name: 'SquatchFlow is open in another tab' })).toHaveCount(0)
  return second
}

test('a dead refresh token signs both tabs out once and keeps the queued edit', async ({ browser, team }, info: TestInfo) => {
  test.setTimeout(120_000)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const context = await browser.newContext({ ...use, storageState: team.statePath })
  const before = `Before Dead ${rand()}`
  const queued = `Queued Dead ${rand()}`
  let otherOrg = ''
  let otherUser = ''

  try {
    // Create the quote before the second tab opens. newQuote reloads /quotes,
    // and that reload would hand the company lock to the waiting tab.
    const first = await context.newPage()
    const quoteId = await newQuote(first)
    await first.getByPlaceholder('Jane Smith').fill(before)
    await expect.poll(async () => (await dbQuote(team.orgId, quoteId))?.customer_name).toBe(before)
    const second = await openPausedTab(context, first)

    await context.setOffline(true)
    await first.getByPlaceholder('Jane Smith').fill(queued)
    await first.getByRole('link', { name: 'Quotes', exact: true }).click()
    await expect(first.locator('.qline', { hasText: queued })).toBeVisible()
    await expect.poll(() => quotesContain(first, queued), { timeout: 10_000 }).toBe(true)
    await first.evaluate(() => dispatchEvent(new Event('pagehide')))
    await holds(async () => (await dbQuote(team.orgId, quoteId))?.customer_name, before, 1_500)

    // Revoke the refresh token on the server, then mark the saved access token
    // expired so the next load has to refresh. The pages are parked first so
    // the still-valid in-memory access token cannot upload the queued edit.
    const { session } = await readAuthSession(context)
    const signedOut = await admin.auth.admin.signOut(session.access_token, 'global')
    if (signedOut.error) throw signedOut.error
    await expireSavedSession(context)
    await first.goto('about:blank')
    await second.goto('about:blank')

    const refresh400: number[] = []
    context.on('response', (res) => {
      if (isRefreshUrl(res.url()) && res.status() === 400) refresh400.push(Date.now())
    })

    await context.setOffline(false)
    // Load one tab first so only that tab spends the dead refresh token.
    // The second tab then follows the signed-out device and shows the same message.
    await first.goto('/quotes')
    await expect(first).toHaveURL(/\/login/, { timeout: 20_000 })
    await expect(first.getByRole('alert')).toHaveText(DEAD_SESSION_MESSAGE)
    await second.goto('/quotes')
    await expect(second).toHaveURL(/\/login/, { timeout: 20_000 })
    await expect(second.getByRole('alert')).toHaveText(DEAD_SESSION_MESSAGE)
    await expect.poll(() => refresh400.length, { timeout: 15_000 }).toBe(1)

    await holds(async () => refresh400.length, 1, 30_000)
    expect(await quotesContain(first, queued)).toBe(true)
    expect(await quotesContain(second, queued)).toBe(true)
    expect((await dbQuote(team.orgId, quoteId))?.customer_name).toBe(before)

    // A different company on the same device must not see or upload that queue.
    const stamp = `${Date.now()}-${rand()}`
    const { data: org, error: orgError } = await admin.from('organizations')
      .insert({ name: `E2E other ${stamp}`, settings: { businessName: `Other ${stamp}`, onboardedAt: new Date().toISOString(), timeZone: 'America/Chicago' } })
      .select('id')
      .single()
    if (orgError || !org) throw orgError ?? new Error('no other org')
    otherOrg = org.id
    await coverCompany(otherOrg)
    const email = `e2e-other-${stamp}@example.com`
    const created = await admin.auth.admin.createUser({ email, password: E2E_PASSWORD, email_confirm: true })
    if (created.error || !created.data.user) throw created.error ?? new Error('no other user')
    otherUser = created.data.user.id
    const { error: memberError } = await admin.from('members').insert({
      org_id: otherOrg, user_id: otherUser, role: 'owner', email, active: true,
    })
    if (memberError) throw memberError

    const writes: string[] = []
    context.on('request', (req) => {
      if (req.method() === 'GET' || req.method() === 'HEAD' || req.method() === 'OPTIONS') return
      if (!req.url().includes('/rest/v1/')) return
      writes.push(`${req.method()} ${req.url()} ${req.postData() || ''}`)
    })

    await signIn(first, email)
    expect(await first.evaluate(() => localStorage.getItem('qm.deadSessionNotice'))).toBeNull()
    await first.goto('/quotes')
    await expect(first.getByRole('button', { name: 'New quote', exact: true }).first()).toBeVisible({ timeout: 20_000 })
    await expect(first.locator('.qline', { hasText: queued })).toHaveCount(0)
    await expect(first.getByText(queued)).toHaveCount(0)
    await holds(async () => (await dbQuote(team.orgId, quoteId))?.customer_name, before, 3_000)
    expect(writes.some((row) => row.includes(quoteId) || row.includes(queued))).toBe(false)
    // The kept queue stays on the device for the first person. It is not shown to the new company.
    expect(await quotesContain(first, queued)).toBe(true)
  } finally {
    await context.close().catch(() => {})
    if (otherOrg) await admin.from('organizations').delete().eq('id', otherOrg)
    if (otherUser) await admin.auth.admin.deleteUser(otherUser)
  }
})

async function invoiceInZone(browser: Browser, statePath: string, use: Record<string, unknown>, timezoneId: string, invoiceId: string) {
  const context = await browser.newContext({ ...use, storageState: statePath, timezoneId })
  const page = await context.newPage()
  await page.goto(`/invoices/${invoiceId}`)
  const timeline = page.getByTestId('invoice-timeline')
  await expect(timeline).toBeVisible({ timeout: 20_000 })
  return { context, page, timeline }
}

test('invoice times stay on America/Chicago when the browser is in another zone', async ({ browser, team }, info: TestInfo) => {
  const { data: org } = await admin.from('organizations').select('settings').eq('id', team.orgId).single()
  await admin.from('organizations').update({
    settings: { ...(org!.settings ?? {}), timeZone: 'America/Chicago' },
  }).eq('id', team.orgId)

  const invoiceId = `inv-tz-${rand()}`
  const number = 910000 + (Date.now() % 10000)
  const { error } = await admin.from('invoices').insert({
    org_id: team.orgId,
    id: invoiceId,
    number,
    deleted: false,
    data: {
      id: invoiceId,
      number,
      status: 'unpaid',
      createdAt: FINISH,
      updatedAt: FINISH,
      jobId: 'j-none',
      total: 100,
      customer: { name: `Zone Check ${rand()}`, phone: '', email: '', address: '' },
      serviceAddress: '',
      description: 'Spring',
      items: [{ id: 'li-1', name: 'Service call', qty: 1, price: 100 }],
      sends: [{ at: FINISH, via: 'email' }],
      lastSentAt: FINISH,
      lastSentVia: 'email',
    },
  })
  expect(error).toBeNull()

  const chicago = formatCompanyEventTime(FINISH, 'America/Chicago')
  const pacific = formatCompanyEventTime(FINISH, 'America/Los_Angeles')
  const tokyo = formatCompanyEventTime(FINISH, 'Asia/Tokyo')
  expect(chicago).not.toBe(pacific)
  expect(chicago).not.toBe(tokyo)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  for (const timezoneId of ['America/Los_Angeles', 'Asia/Tokyo'] as const) {
    const opened = await invoiceInZone(browser, team.statePath, use, timezoneId, invoiceId)
    try {
      await expect(opened.timeline.getByText(chicago, { exact: true }).first()).toBeVisible()
      await expect(opened.timeline.getByText(pacific, { exact: true })).toHaveCount(0)
      await expect(opened.timeline.getByText(tokyo, { exact: true })).toHaveCount(0)
      const browserZone = await opened.page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
      expect(browserZone).toBe(timezoneId)
    } finally {
      await opened.context.close()
    }
  }
})
