// Sends the emails for jobs that were assigned. A database trigger records
// each assignment (job_assignment_alerts); this takes one company's open rows
// and delivers them. Safe to call often: each row is claimed atomically, so
// retries, double taps and two devices send once.
//
// Body: { orgId }  →  { sent, skipped, failed }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireManager(event, orgId)

  const db = adminClient()
  const { data: claimed, error } = await db.rpc('claim_job_assignment_alerts', { p_org_id: orgId, p_limit: 25 })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Couldn’t check for job alerts' })
  const rows = (claimed ?? []) as Array<{ job_id: string, job_rev: number, assignee_id: string, assigned_by: string | null, attempts: number }>
  const origin = appOrigin(event)
  const out = { sent: 0, skipped: 0, failed: 0 }

  for (const r of rows) {
    const key = { org_id: orgId, job_id: r.job_id, job_rev: r.job_rev }
    try {
      const res = await notifyAssignee({ orgId, jobId: r.job_id, assigneeId: r.assignee_id, assignedBy: r.assigned_by, origin })
      await db.from('job_assignment_alerts').update({ status: res.status, sent_at: res.status === 'sent' ? new Date().toISOString() : null }).match(key)
      out[res.status === 'sent' ? 'sent' : 'skipped']++
      if (res.status === 'skipped') console.info('[jobs] assignment alert skipped', { orgId, jobId: r.job_id, reason: res.reason })
    } catch (e) {
      // Back to pending until the attempts run out (the claim stops at 3).
      await db.from('job_assignment_alerts').update({ status: r.attempts >= 3 ? 'failed' : 'pending' }).match(key)
      out.failed++
      console.error('[jobs] assignment alert failed', { orgId, jobId: r.job_id, attempt: r.attempts, error: (e as Error).message })
    }
  }
  return out
})
