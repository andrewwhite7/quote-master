// Vercel cron: day-before, morning-of, and 1-hour-before emails for the assigned tech.
// Same CRON_SECRET check as the customer reminder cron. Counts only.
import process from 'node:process'
import { cronAuthorized } from '../../utils/cronAuth'
import { appOrigin } from '../../utils/quotes'
import { runTechJobReminders } from '../../utils/techJobReminders'

export default defineEventHandler(async (event) => {
  if (!cronAuthorized(getHeader(event, 'authorization'), process.env.CRON_SECRET)) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  return await runTechJobReminders({ origin: appOrigin(event) })
})
