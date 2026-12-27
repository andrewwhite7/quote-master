// Vercel cron, 1st of each month: bills last month's dictation cost beyond the
// included $5 per company. Same CRON_SECRET check as the other cron route.
import process from 'node:process'
import { cronAuthorized } from '../../utils/cronAuth'
import { billTranscribeOverage } from '../../utils/transcribeOverage'

export default defineEventHandler(async (event) => {
  if (!cronAuthorized(getHeader(event, 'authorization'), process.env.CRON_SECRET)) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  return { transcribeOverage: await billTranscribeOverage() }
})
