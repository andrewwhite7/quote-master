// Needs follow-up (#436). Fake customers in this worker's throwaway company.
// The follow-up email button opens the preview and is cancelled. Nothing is sent.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { test, expect, admin, newQuote, dbQuote } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const DAY = 24 * 60 * 60 * 1000
const OUTBOX = 'e2e/.outbox'
const mailTo = (addr: string) => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as { to: string[] }).filter((m) => m.to.includes(addr.toLowerCase()) || m.to.includes(addr))
  : []

test('needs follow-up lists opened and never-opened quotes, and the email stays a preview', async ({ page, team }) => {
  test.setTimeout(120_000)
  const email = `follow-${rand()}@example.com`
  const phone = '469-555-0199'
  const openedName = `Opened ${rand()}`
  const neverName = `Never ${rand()}`
  const lostName = `Lost ${rand()}`
  const sent = new Date(Date.now() - 3 * DAY).toISOString()

  const openedId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill(openedName)
  await page.getByPlaceholder('jane@email.com').fill(email)
  await page.getByPlaceholder('469-555-0100').fill(phone)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: 'Cancel' }).click()
  // Wait until this device has finished uploading the send. Leaving the quote
  // before that upload lands lets the next page pull the old draft back.
  await expect.poll(async () => {
    const first = (await dbQuote(team.orgId, openedId))?.data?.lastSentAt
    if (typeof first !== 'string' || !first) return ''
    await new Promise((resolve) => setTimeout(resolve, 700))
    const second = (await dbQuote(team.orgId, openedId))?.data?.lastSentAt
    return first === second ? first : ''
  }, { timeout: 20_000 }).not.toBe('')
  // Leave the quote before aging it. The open editor can pull the aged row,
  // keep its own un-aged copy, and upload today's send time back over it.
  // Leaving also saves the customer link (`customerId`) onto the quote.
  await page.goto('/quotes')
  // The link route stamps lastSentAt on the server, then this device stamps a
  // slightly later lastSentAt and uploads it. Aging before that upload lands
  // lets the dirty local copy win the merge and put today's send time back.
  // Sync uploads are debounced 1200ms, so the stable window has to be longer.
  await expect.poll(async () => {
    const first = await dbQuote(team.orgId, openedId)
    const sentAt = first?.data?.lastSentAt
    const customerId = first?.data?.customerId
    if (typeof sentAt !== 'string' || !sentAt || typeof customerId !== 'string' || !customerId) return ''
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const second = await dbQuote(team.orgId, openedId)
    return second?.data?.lastSentAt === sentAt && second?.data?.customerId === customerId ? sentAt : ''
  }, { timeout: 20_000 }).not.toBe('')
  await page.goto('/settings')
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })

  const saved = await dbQuote(team.orgId, openedId)
  const base = { ...(saved!.data as Record<string, unknown>) }
  async function insertAged(name: string, views: number) {
    const id = `fu-${rand()}`
    const data = {
      ...base,
      id,
      status: 'sent',
      lastSentAt: sent,
      updatedAt: sent,
      customer: { ...(base.customer as object), name, phone: `469-555-${String(1000 + Math.floor(Math.random() * 9000))}`, email: `${name.replace(/\s+/g, '-').toLowerCase()}@example.com` },
      customerId: undefined,
      followedUpAt: null,
      snoozeUntil: null,
      lostAt: null,
    }
    const { error } = await admin.from('quotes').insert({
      org_id: team.orgId,
      id,
      data,
      view_count: views,
      last_viewed_at: views ? sent : null,
    })
    expect(error).toBeNull()
    return id
  }
  const neverId = await insertAged(neverName, 0)
  const lostId = await insertAged(lostName, 0)

  async function ageOpened() {
    const latest = await dbQuote(team.orgId, openedId)
    const data = { ...(latest!.data as Record<string, unknown>), status: 'sent', lastSentAt: sent, updatedAt: sent, followedUpAt: null, snoozeUntil: null, lostAt: null }
    const { error: ageError } = await admin.from('quotes').update({
      data,
      view_count: 2,
      last_viewed_at: sent,
    }).eq('org_id', team.orgId).eq('id', openedId)
    expect(ageError).toBeNull()
  }
  await ageOpened()
  // A late upload can still land after the age write. Put the aged send back
  // if that happens, then confirm it stayed.
  await expect.poll(async () => {
    const row = await dbQuote(team.orgId, openedId)
    if (row?.data?.lastSentAt !== sent || row?.view_count !== 2) {
      await ageOpened()
      return ''
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
    const again = await dbQuote(team.orgId, openedId)
    return again?.data?.lastSentAt === sent && again?.view_count === 2 ? sent : ''
  }, { timeout: 20_000 }).toBe(sent)

  await page.goto('/')
  await expect(page.getByTestId('attention-needs-follow-up')).toContainText(/quote needs follow-up|quotes need follow-up/, { timeout: 20_000 })
  await page.getByTestId('attention-needs-follow-up').getByRole('link', { name: 'Review' }).click()
  await expect(page).toHaveURL(/followUp=needs/)
  await expect(page.getByTestId('follow-up-opened')).toContainText(openedName, { timeout: 20_000 })
  await expect(page.getByTestId('follow-up-never')).toContainText(neverName)
  await expect(page.getByTestId('follow-up-never')).toContainText(lostName)
  await expect(page.getByTestId('follow-up-opened')).not.toContainText(neverName)

  const opened = page.getByTestId('follow-up-row').filter({ hasText: openedName })
  await expect(opened.getByRole('link', { name: `Call ${openedName}` })).toHaveAttribute('href', 'tel:+14695550199')
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  await opened.getByRole('button', { name: 'Copy link' }).click()
  await expect(page.getByText('Link copied', { exact: true })).toBeVisible()
  await expect.poll(async () => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/s\/[A-Za-z0-9_-]+/)

  await opened.getByRole('button', { name: 'Send follow-up email' }).click()
  const preview = page.getByTestId('follow-up-email-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText(email)
  await expect(preview).toContainText('Nothing sends until you tap Send follow-up')
  await expect(preview.getByRole('button', { name: 'Send follow-up' })).toBeVisible()
  await preview.getByRole('button', { name: 'Cancel' }).click()
  await expect(preview).toHaveCount(0)
  expect(mailTo(email)).toHaveLength(0)

  await opened.getByRole('button', { name: 'Mark followed up' }).click()
  await expect(page.getByText('Marked followed up', { exact: true })).toBeVisible()
  await expect(page.getByTestId('follow-up-opened')).not.toContainText(openedName)
  await expect.poll(async () => {
    const data = (await dbQuote(team.orgId, openedId))?.data as { followedUpAt?: string, updatedAt?: string, lastSentAt?: string } | undefined
    return !!data?.followedUpAt && data.updatedAt === data.lastSentAt
  }).toBe(true)

  const quiet = page.getByTestId('follow-up-row').filter({ hasText: neverName })
  await quiet.getByRole('button', { name: 'Snooze' }).click()
  await page.getByRole('button', { name: 'Snooze 7 days' }).click()
  await expect(page.getByText('Snoozed for 7 days', { exact: true })).toBeVisible()
  await expect.poll(async () => {
    const data = (await dbQuote(team.orgId, neverId))?.data as { snoozeUntil?: string, updatedAt?: string, lastSentAt?: string } | undefined
    return !!data?.snoozeUntil && data.updatedAt === data.lastSentAt
  }).toBe(true)

  const lost = page.getByTestId('follow-up-row').filter({ hasText: lostName })
  await lost.getByRole('button', { name: 'Mark lost' }).click()
  await page.getByTestId('follow-up-lost-confirm').click()
  await expect(page.getByText('Marked lost', { exact: true })).toBeVisible()
  await expect.poll(async () => {
    const data = (await dbQuote(team.orgId, lostId))?.data as { lostAt?: string, status?: string, updatedAt?: string, lastSentAt?: string } | undefined
    return data?.status === 'sent' && typeof data.lostAt === 'string' && data.lostAt.length > 0 && data.updatedAt === data.lastSentAt
  }).toBe(true)

  // A mark is not a new version of the quote. The owner must not be told to send again.
  async function expectNoResend(id: string, marker: string) {
    await page.goto(`/q/${id}`)
    await expect(page.getByTestId(marker)).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('The customer link has an older version.')).toHaveCount(0)
  }
  await expectNoResend(openedId, 'followed-up-on')
  await expectNoResend(neverId, 'quote-snoozed')
  await expectNoResend(lostId, 'quote-marked-lost')

  await page.goto('/settings')
  const sw = page.getByTestId('quote-follow-up-switch')
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => {
    const { data } = await admin.from('organizations').select('settings').eq('id', team.orgId).single()
    return (data?.settings as { quoteFollowUp?: boolean } | null)?.quoteFollowUp
  }, { timeout: 15_000 }).toBe(false)
  await page.goto('/')
  await expect(page.getByTestId('attention-needs-follow-up')).toHaveCount(0)
  await page.goto('/quotes?followUp=needs')
  await expect(page.getByTestId('follow-up-off')).toBeVisible()
  expect(mailTo(email)).toHaveLength(0)
})
