// Due for a tune-up (#438). Fake customers in this worker's throwaway company.
// The reminder button opens the preview and is cancelled. Nothing is sent.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { test, expect, admin, createUser, signIn, userClient } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)
const OUTBOX = 'e2e/.outbox'
const mailTo = (addr: string) => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as { to: string[] }).filter((m) => m.to.includes(addr.toLowerCase()) || m.to.includes(addr))
  : []

function monthsAgoIso(months: number) {
  const d = new Date()
  d.setMonth(d.getMonth() - months)
  return d.toISOString()
}

async function marksTableReady() {
  const { error } = await admin.from('tune_up_marks').select('id').limit(1)
  return !(error?.code === '42P01' || error?.code === 'PGRST205')
}

test('due tune-up list shows an aged customer, call link, and a reminder preview', async ({ page, team, browser }, info) => {
  test.setTimeout(90_000)
  const dueName = `Tune Due ${rand()}`
  const recentName = `Tune Recent ${rand()}`
  const email = `tune-${rand()}@example.com`
  const phone = '469-555-0188'
  const dueJob = `tune-due-${rand()}`
  const recentJob = `tune-recent-${rand()}`

  const { error: dueError } = await admin.from('jobs').insert({
    org_id: team.orgId,
    id: dueJob,
    data: {
      id: dueJob,
      status: 'paid',
      completedAt: monthsAgoIso(12),
      updatedAt: monthsAgoIso(12),
      createdAt: monthsAgoIso(12),
      customerId: `cust-${dueJob}`,
      customer: { name: dueName, phone, email, address: '18 Tune St' },
      serviceAddress: '18 Tune St',
      description: 'Spring replacement',
      items: [{ id: 'li-1', name: 'Spring replacement', qty: 1, price: 0 }],
      scheduledDate: '',
      arrivalWindow: '',
      assigneeId: '',
      assigneeName: '',
    },
  })
  expect(dueError).toBeNull()

  const { error: recentError } = await admin.from('jobs').insert({
    org_id: team.orgId,
    id: recentJob,
    data: {
      id: recentJob,
      status: 'completed',
      completedAt: monthsAgoIso(1),
      updatedAt: monthsAgoIso(1),
      createdAt: monthsAgoIso(1),
      customerId: `cust-${recentJob}`,
      customer: { name: recentName, phone: '469-555-0177', email: `recent-${rand()}@example.com`, address: '2 Recent St' },
      serviceAddress: '2 Recent St',
      description: 'Tune-up',
      items: [{ id: 'li-2', name: 'Tune-up', qty: 1, price: 0 }],
      scheduledDate: '',
      arrivalWindow: '',
      assigneeId: '',
      assigneeName: '',
    },
  })
  expect(recentError).toBeNull()

  await page.goto('/tune-up')
  await expect(page.getByRole('heading', { name: 'Due for a tune-up' })).toBeVisible({ timeout: 20_000 })
  const due = page.getByTestId('tune-up-row').filter({ hasText: dueName })
  await expect(due).toBeVisible({ timeout: 20_000 })
  await expect(due).toContainText('18 Tune St')
  await expect(due).toContainText('Spring replacement')
  await expect(page.getByTestId('tune-up-row').filter({ hasText: recentName })).toHaveCount(0)
  await expect(due.getByRole('link', { name: `Call ${dueName}` })).toHaveAttribute('href', 'tel:+14695550188')

  await due.getByRole('button', { name: 'Send tune-up reminder' }).click()
  const preview = page.getByTestId('tune-up-email-preview')
  await expect(preview).toBeVisible()
  await expect(preview).toContainText(email)
  await expect(preview).toContainText('Nothing sends until you tap Send reminder')
  await expect(preview).toContainText('book a tune-up')
  await preview.getByRole('button', { name: 'Cancel' }).click()
  await expect(preview).toHaveCount(0)
  expect(mailTo(email)).toHaveLength(0)

  if (await marksTableReady()) {
    await due.getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByText('Skipped', { exact: true })).toBeVisible()
    await expect(page.getByTestId('tune-up-row').filter({ hasText: dueName })).toHaveCount(0)
    await expect.poll(async () => {
      const { data } = await admin.from('tune_up_marks').select('status').eq('org_id', team.orgId).eq('id', `c:cust-${dueJob}`).maybeSingle()
      return data?.status ?? ''
    }).toBe('skip')
  } else {
    await expect(page.getByTestId('tune-up-marks-pending')).toBeVisible()
  }

  await page.goto('/settings')
  const sw = page.getByTestId('tune-up-switch')
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => {
    const { data } = await admin.from('organizations').select('settings').eq('id', team.orgId).single()
    return (data?.settings as { tuneUpList?: boolean } | null)?.tuneUpList
  }, { timeout: 15_000 }).toBe(false)
  await page.goto('/tune-up')
  await expect(page.getByTestId('tune-up-off')).toBeVisible({ timeout: 20_000 })
  await page.goto('/settings')
  await page.getByTestId('tune-up-switch').click()
  await expect.poll(async () => {
    const { data } = await admin.from('organizations').select('settings').eq('id', team.orgId).single()
    return (data?.settings as { tuneUpList?: boolean } | null)?.tuneUpList
  }, { timeout: 15_000 }).toBe(true)

  const tech = await createUser(team, 'tech', `tech-tune-${info.workerIndex}-${rand()}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const techPage = await ctx.newPage()
  await signIn(techPage, tech.email)
  await techPage.goto('/tune-up')
  await expect(techPage).toHaveURL('/')
  const { token } = await userClient(tech.email)
  const denied = await techPage.request.get(`/api/tune-up/list?orgId=${team.orgId}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  expect(denied.status()).toBe(403)
  await ctx.close()

  const other = await admin.from('organizations').insert({ name: `E2E other ${rand()}` }).select('id').single()
  expect(other.error).toBeNull()
  const otherId = other.data!.id as string
  try {
    const { token: ownerToken } = await userClient(team.owner.email)
    const crossed = await page.request.get(`/api/tune-up/list?orgId=${otherId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    expect(crossed.status()).toBe(403)
    if (await marksTableReady()) {
      await admin.from('tune_up_marks').insert({
        org_id: otherId,
        id: 'c:other',
        status: 'skip',
        cycle_key: 'other|2025-01-01|',
      })
      const mark = await page.request.post('/api/tune-up/mark', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        data: { orgId: otherId, rowId: 'c:other', status: 'contacted', cycleKey: 'other|2025-01-01|' },
      })
      expect(mark.status()).toBe(403)
      const { data: kept } = await admin.from('tune_up_marks').select('status').eq('org_id', otherId).eq('id', 'c:other').maybeSingle()
      expect(kept?.status).toBe('skip')
    }
  } finally {
    await admin.from('organizations').delete().eq('id', otherId)
  }

  expect(mailTo(email)).toHaveLength(0)
})
