// Monthly dictation usage and cost for one company (last 6 months). Owner or admin only.
import { requireBillingManager } from '../../utils/companyBilling'
import { monthUsage } from '../../utils/transcribeCost'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const orgId = getQuery(event).orgId
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  await requireBillingManager(event, orgId)
  const { data, error } = await adminClient().from('transcribe_monthly')
    .select('month, requests, seconds, cost_usd, overage_billed_at').eq('org_id', orgId).order('month', { ascending: false }).limit(6)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read dictation usage' })
  return { months: (data ?? []).map(monthUsage) }
})
