// Vercel cron: automatic customer emails that are time based (day-before
// reminder). Vercel sends `Authorization: Bearer <CRON_SECRET>` when the
// project has CRON_SECRET set. Anything else gets 401. Response is counts only.
import process from 'node:process'
import { cronAuthorized } from '../../utils/cronAuth'
import { runDayBeforeReminders } from '../../utils/dayBeforeNotify'

export default defineEventHandler(async (event) => {
  if (!cronAuthorized(getHeader(event, 'authorization'), process.env.CRON_SECRET)) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  return { dayBefore: await runDayBeforeReminders() }
})
