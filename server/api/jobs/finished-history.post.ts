import { adminClient, isUuid, requireManager } from '../../utils/team'
import { flushJobFinishedNotifications, isFinishedStatus, isHistoricalJob, JOB_FINISHED_KIND } from '../../utils/jobFinishedNotify'
import { appOrigin } from '../../utils/quotes'

export default defineEventHandler(async (event) => {
  const { orgId, jobId, resendAfter } = await readBody(event) ?? {}
  if (!isUuid(orgId) || typeof jobId !== 'string' || !jobId || jobId.length > 64)
    throw createError({ statusCode: 400, statusMessage: 'Missing company or job' })
  const { user } = await requireManager(event, orgId)
  const db = adminClient()
  const key = { org_id: orgId, job_id: jobId, kind: JOB_FINISHED_KIND }
  async function history() {
    const { data, error } = await db.from('customer_notifications')
      .select('status,outcome,created_at,claimed_at,sent_at').match(key)
      .order('created_at', { ascending: false }).limit(5)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not load email history' })
    return data ?? []
  }
  const rows = await history()
  if (resendAfter === undefined) return rows

  const { data: job, error } = await db.from('jobs').select('data')
    .match({ org_id: orgId, id: jobId, deleted: false }).maybeSingle()
  if (error || !isFinishedStatus(job?.data?.status) || isHistoricalJob(job?.data))
    throw createError({ statusCode: 409, statusMessage: 'Wait for the completed job to sync' })

  // Each terminal attempt permits one successor. Concurrent clicks share
  // the same primary key. A missing original uses the trigger's key.
  const latest = rows[0]
  if (resendAfter !== (latest?.created_at ?? null) || latest?.status === 'sending')
    return rows
  if (latest?.status !== 'pending') {
    const { error: insertError } = await db.from('customer_notifications').insert({
      ...key, schedule_key: latest ? 'resend:' + latest.created_at : '',
    })
    if (insertError?.code === '23505') return history()
    if (insertError) throw createError({ statusCode: 500, statusMessage: 'Could not queue email' })
  }
  await flushJobFinishedNotifications({ orgId, userId: user.id, origin: appOrigin(event) })
  return history()
})
