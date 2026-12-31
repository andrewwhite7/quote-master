// Sends the combined job-finished + Google review email. A database trigger
// records the first completion (customer_notifications); this takes one
// company's open job_finished rows and delivers them. Safe to call often:
// each row is claimed atomically, so retries and a second save send once.
// A repeat call with nothing pending is a no-op: no second email, review,
// text, payment, or scoreboard change.
//
// Any active member may kick delivery, including a tech who marked the job
// complete. The response is counts only: no invoice totals, pay links, or
// customer addresses.
//
// Body: { orgId }  →  { sent, redirected, skipped, held, failed }
import { flushJobFinishedNotifications } from '../../utils/jobFinishedNotify'
import { appOrigin } from '../../utils/quotes'
import { caller, isUuid } from '../../utils/team'

export default defineEventHandler(async (event) => {
  const body = await readBody<{ orgId?: string }>(event)
  const orgId = body?.orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const { user } = await caller(event, orgId)
  const result = await flushJobFinishedNotifications({
    orgId,
    origin: appOrigin(event),
    userId: user.id,
  })
  // Counts only. A tech client must never receive invoice totals or pay links.
  return {
    sent: result.sent,
    redirected: result.redirected,
    skipped: result.skipped,
    held: result.held,
    failed: result.failed,
  }
})
