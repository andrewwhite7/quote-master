// QA trigger for assigned-tech pre-job reminders. Preview and dev get no
// Vercel cron, so an owner or admin of a QA Sandbox company runs the same
// reconcile by hand. Refuses any company that is not qa_sandbox.
//
// Body: { orgId, at? }  →  { dayBefore, morningOf, oneHourBefore }
import { runTechJobReminders } from '../../utils/techJobReminders'
import { appOrigin, getOrg } from '../../utils/quotes'
import { isUuid, requireManager } from '../../utils/team'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string, at?: string }>(event)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireManager(event, orgId)
  const org = await getOrg(orgId)
  if (!org.qaSandbox) throw createError({ statusCode: 403, statusMessage: 'This trigger only runs for the QA Sandbox company' })
  const at = body?.at ? new Date(body.at) : undefined
  if (at && Number.isNaN(at.getTime())) throw createError({ statusCode: 400, statusMessage: 'Invalid time' })
  return await runTechJobReminders({ at, orgId, qaSandboxOnly: true, origin: appOrigin(event) })
})
