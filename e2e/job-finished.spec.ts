// Combined job-finished + Google review email. A database trigger records the
// first completion; POST /api/jobs/job-finished delivers it. Nothing is really
// sent: the test server writes each email to e2e/.outbox.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { test, expect, admin, createUser, userClient, holds } from './fixtures'

interface Mail { to: string[], subject: string, text: string, html: string }
const OUTBOX = 'e2e/.outbox'
const MIGRATION = 'supabase/migrations/20261222180000_job_finished_notifications.sql'
const REVIEW = 'https://example.com/qa-review'

test.beforeAll(async () => {
  const { error } = await admin.from('customer_notifications').select('job_id').limit(1)
  if (error?.code === '42P01' || error?.code === 'PGRST205') {
    const msg = `customer_notifications table is missing. Apply slice 1 and ${MIGRATION} on the dev project.`
    if (process.env.BILLING_TABLE_REQUIRED === '1') throw new Error(msg)
    test.skip(true, msg)
  }
})

const mailTo = (addr: string): Mail[] => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr))
  : []
const finishedTo = (addr: string) => mailTo(addr).filter((m) => m.subject.includes('is complete'))

async function enableFinishedMail(orgId: string, reviewUrl = REVIEW) {
  const { data } = await admin.from('organizations').select('settings').eq('id', orgId).single()
  await admin.from('organizations').update({
    settings: {
      ...(data!.settings ?? {}),
      notifyJobFinished: true,
      reviewUrl,
      quietHoursStart: '00:00',
      quietHoursEnd: '00:00',
    },
  }).eq('id', orgId)
}

const jobData = (id: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'in_progress', description: 'Replace springs', notes: '',
  scheduledDate: '2026-12-20', arrivalWindow: '8-10 AM', serviceAddress: '1 Test St',
  assigneeName: 'Pat Tech',
  items: [{ id: 'li-1', name: 'Torsion spring', qty: 2, price: 189 }],
  customer: { name: 'Finish Test', phone: '5551234567', email: `finish-${id}@example.com` },
  ...extra,
})

test('plain page loads POST job-finished at most once per session, including remounts', async ({ page, team }) => {
  await page.goto('/settings')
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })
  await page.evaluate((orgId) => localStorage.removeItem(`qm.jobFinishedKick.${orgId}`), team.orgId)
  const calls: number[] = []
  page.on('response', (res) => {
    if (res.request().method() !== 'POST' || !res.url().includes('/api/jobs/job-finished')) return
    // A 401 retry is the same kick (#593), not a second page-load flush.
    if (res.status() === 401) return
    calls.push(res.status())
  })
  for (const path of ['/', '/quotes', '/jobs', '/customers', '/settings']) {
    await page.goto(path)
    await expect(page.getByRole('heading').first()).toBeVisible()
  }
  await page.goto('/settings')
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })
  expect(calls.length, `job-finished POSTs on plain loads in ${team.orgId}`).toBeLessThanOrEqual(1)
  const afterBurst = calls.length
  await page.reload()
  await expect(page.getByText(/All synced/)).toBeVisible({ timeout: 20_000 })
  await holds(async () => calls.length, afterBurst, 2_000)
  expect(calls.length).toBe(afterBurst)
})

test('completing a job sends one job-finished email, and saving again sends nothing more', async ({ request, team }) => {
  await enableFinishedMail(team.orgId)
  const { db, token } = await userClient(team.owner.email)
  const id = `job-fin-${Date.now()}`
  const email = `finish-${id}@example.com`
  const save = (data: Record<string, unknown>) => db.from('jobs').upsert({ org_id: team.orgId, id, data }, { onConflict: 'org_id,id' })
  const deliver = () => request.post('/api/jobs/job-finished', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })

  expect((await save(jobData(id))).error).toBeNull()
  expect((await deliver()).status()).toBe(200)
  expect(finishedTo(email)).toHaveLength(0)

  expect((await save(jobData(id, { status: 'completed', customer: { name: 'Finish Test', phone: '5551234567', email } }))).error).toBeNull()
  const first = await deliver()
  expect(first.status()).toBe(200)
  const body = await first.json() as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['failed', 'held', 'redirected', 'sent', 'skipped'])
  expect(JSON.stringify(body)).not.toMatch(/total|balance|invoiceId|payUrl/i)

  const [mail, ...more] = finishedTo(email)
  expect(more).toHaveLength(0)
  expect(mail!.subject).toMatch(/Your visit from .+ is complete/)
  expect(mail!.text).toContain('Torsion spring')
  expect(mail!.text).not.toMatch(/\$189/)
  expect(mail!.html).not.toMatch(/\$189/)
  expect(mail!.html).toContain('Leave a Google review')
  expect(mail!.html).toContain(REVIEW)
  expect(mail!.html).not.toMatch(/if you were happy/i)
  expect(mail!.text).not.toMatch(/\/pay\//)

  expect((await save(jobData(id, { status: 'completed', description: 'edited', customer: { name: 'Finish Test', phone: '5551234567', email } }))).error).toBeNull()
  await deliver()
  expect(finishedTo(email)).toHaveLength(1)
})

test('a blank review URL still sends the job-finished email and omits the review button', async ({ request, team }) => {
  await enableFinishedMail(team.orgId, '')
  const { db, token } = await userClient(team.owner.email)
  const id = `job-norev-${Date.now()}`
  const email = `finish-${id}@example.com`
  await db.from('jobs').upsert({
    org_id: team.orgId, id, data: jobData(id, { status: 'completed', customer: { name: 'Finish Test', email } }),
  }, { onConflict: 'org_id,id' })
  await request.post('/api/jobs/job-finished', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  const [mail] = finishedTo(email)
  expect(mail).toBeTruthy()
  expect(mail!.html).not.toContain('Leave a Google review')
  expect(mail!.html).not.toContain('g.page/r/CUKhGHsgGj3yEAE')
})

test('imported historical jobs send nothing', async ({ request, team }) => {
  await enableFinishedMail(team.orgId)
  const { db, token } = await userClient(team.owner.email)
  const id = `job-hist-${Date.now()}`
  const email = `finish-${id}@example.com`
  await db.from('jobs').upsert({
    org_id: team.orgId, id,
    data: jobData(id, {
      status: 'completed',
      customer: { name: 'History Test', email },
      historical: { source: 'hcp', externalId: 'h1', invoiceNumber: '9', totalCents: 1000, batch: 'b' },
    }),
  }, { onConflict: 'org_id,id' })
  await request.post('/api/jobs/job-finished', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(finishedTo(email)).toHaveLength(0)
})

test('a tech marking a job complete can kick delivery and does not get invoice totals back', async ({ request, team }) => {
  await enableFinishedMail(team.orgId)
  const tech = await createUser(team, 'tech', 'finisher')
  const { db, token } = await userClient(tech.email)
  const id = `job-tech-${Date.now()}`
  const email = `finish-${id}@example.com`
  // Techs cannot write jobs through the table; they use tech_upsert_job.
  const started = jobData(id, { status: 'in_progress', assigneeId: tech.id, customer: { name: 'Tech Finish', email } })
  const created = await db.rpc('tech_upsert_job', { p_org_id: team.orgId, p_id: id, p_data: started, p_rev: 0 })
  expect(created.error).toBeNull()
  const rev = (created.data as Array<{ rev: number }> | null)?.[0]?.rev ?? 0
  const completed = await db.rpc('tech_upsert_job', {
    p_org_id: team.orgId, p_id: id, p_data: { ...started, status: 'completed' }, p_rev: rev,
  })
  expect(completed.error).toBeNull()
  const res = await request.post('/api/jobs/job-finished', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(res.status()).toBe(200)
  const body = await res.json() as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['failed', 'held', 'redirected', 'sent', 'skipped'])
  expect(body).not.toHaveProperty('total')
  expect(body).not.toHaveProperty('balance')
  expect(JSON.stringify(body)).not.toMatch(/@example\.com|\/pay\/|\/c\//)
  expect(finishedTo(email).length).toBeGreaterThanOrEqual(1)
})

test('the toggle off sends nothing', async ({ request, team }) => {
  const { data } = await admin.from('organizations').select('settings').eq('id', team.orgId).single()
  await admin.from('organizations').update({
    settings: { ...(data!.settings ?? {}), notifyJobFinished: false, quietHoursStart: '00:00', quietHoursEnd: '00:00' },
  }).eq('id', team.orgId)
  const { db, token } = await userClient(team.owner.email)
  const id = `job-off-${Date.now()}`
  const email = `finish-${id}@example.com`
  await db.from('jobs').upsert({
    org_id: team.orgId, id, data: jobData(id, { status: 'completed', customer: { name: 'Off Test', email } }),
  }, { onConflict: 'org_id,id' })
  await request.post('/api/jobs/job-finished', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(finishedTo(email)).toHaveLength(0)
})

test('Change status → Completed sends without invoicing and allows a logged resend', async ({ page, team }) => {
  await enableFinishedMail(team.orgId)
  const id = `job-status-${Date.now()}`
  const email = `finish-${id}@example.com`
  expect((await admin.from('jobs').insert({ org_id: team.orgId, id, data: jobData(id) })).error).toBeNull()
  await page.goto(`/jobs/${id}`)
  await page.getByRole('button', { name: 'Change status' }).click()
  await page.getByRole('button', { name: 'Completed', exact: true }).click()
  const sent = page.getByText('Job finished email · sent', { exact: true })
  await expect(sent).toHaveCount(1, { timeout: 20000 })
  expect(finishedTo(email)).toHaveLength(1)
  expect(finishedTo(email)[0]!.text).not.toContain('/pay/')
  await page.getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByText('Resend job finished email').click()
  await expect(sent).toHaveCount(2, { timeout: 20000 })
  expect(finishedTo(email)).toHaveLength(2)
})
