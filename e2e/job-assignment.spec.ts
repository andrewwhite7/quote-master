// Job assignment emails. A database trigger records each assignment when the
// job uploads; POST /api/jobs/assignment-alerts delivers it. Nothing is really
// sent: the test server writes each email to e2e/.outbox.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { test, expect, admin, createUser } from './fixtures'

interface Mail { to: string[], subject: string, text: string, html: string }
const OUTBOX = 'e2e/.outbox'
const MIGRATION = 'supabase/migrations/20261213200000_job_assignment_alerts.sql'

// Migrations are applied by hand on the dev project (see e2e/billingTable.ts).
// Say so plainly if this one is missing, instead of failing on a later count.
test.beforeAll(async () => {
  const { error } = await admin.from('job_assignment_alerts').select('job_id').limit(1)
  if (error?.code === '42P01' || error?.code === 'PGRST205') {
    const msg = `job_assignment_alerts table is missing. Apply ${MIGRATION} on the dev project.`
    if (process.env.BILLING_TABLE_REQUIRED === '1') throw new Error(msg)
    test.skip(true, msg)
  }
})
const mailTo = (addr: string): Mail[] => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr))
  : []

/** A signed-in client for this user, so the database sees them as auth.uid(). */
async function signedIn(email: string): Promise<{ db: SupabaseClient, token: string }> {
  const { data: link, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })
  const verified = await db.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })
  if (verified.error) throw verified.error
  const token = (await db.auth.getSession()).data.session?.access_token
  if (!token) throw new Error('no session')
  return { db, token }
}

const jobData = (id: string, assigneeId: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'scheduled', assigneeId, assigneeName: '', description: 'Replace springs', notes: '',
  scheduledDate: '2026-12-20', arrivalWindow: '8-10 AM', serviceAddress: '1 Test St',
  customer: { name: 'Assign Test', phone: '5551234567', email: '' }, ...extra,
})

test('assigning a job emails the tech once, and saving again sends nothing more', async ({ request, team }) => {
  const tech = await createUser(team, 'tech', 'assignee')
  const { db, token } = await signedIn(team.owner.email)
  const id = `job-${Date.now()}`
  const save = (data: Record<string, unknown>) => db.from('jobs').upsert({ org_id: team.orgId, id, data }, { onConflict: 'org_id,id' })
  const deliver = () => request.post('/api/jobs/assignment-alerts', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })

  expect((await save(jobData(id, tech.id))).error).toBeNull()
  expect((await deliver()).status()).toBe(200)
  // Two callers at once: one email.
  await Promise.all([deliver(), deliver()])
  const [mail, ...more] = mailTo(tech.email)
  expect(more).toHaveLength(0)
  expect(mail!.subject).toMatch(/^New job assigned to you: Assign Test, /)
  expect(mail!.html).toContain(`/jobs/${id}`)
  expect(mail!.html).toContain('Open job')

  // The same data again, or another edit: no second email.
  expect((await save(jobData(id, tech.id))).error).toBeNull()
  expect((await save(jobData(id, tech.id, { notes: 'edited' }))).error).toBeNull()
  await deliver()
  expect(mailTo(tech.email)).toHaveLength(1)
})

test('assigning yourself, or an inactive member, sends nothing', async ({ request, team }) => {
  const gone = await createUser(team, 'tech', 'inactive')
  await admin.from('members').update({ active: false }).eq('org_id', team.orgId).eq('user_id', gone.id)
  const { db, token } = await signedIn(team.owner.email)
  const a = `job-self-${Date.now()}`
  const b = `job-gone-${Date.now()}`
  await db.from('jobs').upsert({ org_id: team.orgId, id: a, data: jobData(a, team.owner.id) }, { onConflict: 'org_id,id' })
  await db.from('jobs').upsert({ org_id: team.orgId, id: b, data: jobData(b, gone.id) }, { onConflict: 'org_id,id' })
  const res = await request.post('/api/jobs/assignment-alerts', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(res.status()).toBe(200)
  expect(mailTo(team.owner.email)).toHaveLength(0)
  expect(mailTo(gone.email)).toHaveLength(0)
})

test('a tech cannot call the endpoint', async ({ request, team }) => {
  const tech = await createUser(team, 'tech', 'caller')
  const { token } = await signedIn(tech.email)
  const res = await request.post('/api/jobs/assignment-alerts', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(res.status()).toBe(403)
  const none = await request.post('/api/jobs/assignment-alerts', { data: { orgId: team.orgId } })
  expect(none.status()).toBe(401)
})

test('an assignment saved earlier (as an offline one would be) sends when it is delivered later', async ({ request, team }) => {
  const tech = await createUser(team, 'tech', 'late')
  const { db, token } = await signedIn(team.owner.email)
  const id = `job-late-${Date.now()}`
  await db.from('jobs').upsert({ org_id: team.orgId, id, data: jobData(id, tech.id) }, { onConflict: 'org_id,id' })
  // Nobody called the endpoint at save time. The row waits.
  expect(mailTo(tech.email)).toHaveLength(0)
  await request.post('/api/jobs/assignment-alerts', { headers: { Authorization: `Bearer ${token}` }, data: { orgId: team.orgId } })
  expect(mailTo(tech.email)).toHaveLength(1)
})
