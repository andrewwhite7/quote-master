// Whether this customer already has a portal link. Does not create one.
// Query: orgId, customerId → { state: 'none' | 'active' | 'off', expiresAt }
import { caller, isUuid, adminClient } from '../../utils/team'
import { isCustomerId, type PortalLinkRow } from '../../utils/customerPortal'

export function portalRowState(row: Pick<PortalLinkRow, 'revoked_at' | 'expires_at'> | null, now = new Date()): 'none' | 'active' | 'off' {
  if (!row) return 'none'
  if (row.revoked_at) return 'off'
  const exp = new Date(row.expires_at).getTime()
  if (!Number.isFinite(exp) || exp <= now.getTime()) return 'off'
  return 'active'
}

export default defineEventHandler(async (event) => {
  const q = getQuery(event)
  const orgId = q.orgId
  const customerId = q.customerId
  if (!isUuid(orgId) || !isCustomerId(customerId)) throw createError({ statusCode: 400, statusMessage: 'Missing customer' })
  await caller(event, orgId)
  const { data, error } = await adminClient().from('customer_portal_links')
    .select('expires_at, revoked_at')
    .eq('org_id', orgId)
    .eq('customer_id', customerId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Try again in a minute.' })
  const row = data as Pick<PortalLinkRow, 'expires_at' | 'revoked_at'> | null
  return { state: portalRowState(row), expiresAt: row?.expires_at ?? null }
})
