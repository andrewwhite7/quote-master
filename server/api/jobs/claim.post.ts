import { createClient } from '@supabase/supabase-js'
import { claimHttpError, notifyJobClaim } from '../../utils/techClaim'

// A tech claims one unassigned job. The database update is the race guard.
// The owner email is best-effort and never undoes a claim that already landed.
//
// Body: { orgId, jobId }
export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, jobId?: string }>(event)
  const { orgId, jobId } = body ?? {}
  if (!isUuid(orgId) || typeof jobId !== 'string' || !jobId || jobId.length > 64) {
    throw createError({ statusCode: 400, statusMessage: 'Missing job' })
  }
  const { role } = await caller(event, orgId)
  if (role !== 'tech') throw createError({ statusCode: 403, statusMessage: 'Only a tech can pick up an open job' })
  const token = getHeader(event, 'authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })

  const pub = useRuntimeConfig().public.supabase as { url?: string, key?: string }
  if (!pub?.url || !pub?.key) throw createError({ statusCode: 500, statusMessage: 'Server is missing Supabase settings' })
  const db = createClient(pub.url, pub.key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
  const { data, error } = await db.rpc('claim_open_job', { p_org_id: orgId, p_job_id: jobId })
  if (error) throw createError(claimHttpError(error.message))

  const job = (data ?? null) as { assigneeName?: unknown } | null
  const techName = job && typeof job.assigneeName === 'string' ? job.assigneeName : ''
  await notifyJobClaim(orgId, jobId, techName)
  return { job: data }
})
