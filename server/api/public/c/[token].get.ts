// What a customer's portal link shows. Public (no account). One token is
// bound to one company and one customer. A bad, expired, or revoked token
// is the same 404. Costs, notes, and other customers are not in the payload.
import { clientInfo } from '../../../utils/links'
import { allowPortalLookup, portalSecret, readCustomerPortal } from '../../../utils/customerPortal'
import { adminClient } from '../../../utils/team'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'X-Robots-Tag', 'noindex')
  let ip = 'unknown'
  try {
    ip = clientInfo(event).ip || 'unknown'
  } catch {
    ip = 'unknown'
  }
  if (!allowPortalLookup(ip)) throw createError({ statusCode: 429, statusMessage: 'Try again in a minute.' })
  const token = getRouterParam(event, 'token') ?? ''
  return readCustomerPortal(adminClient(), token, portalSecret())
})
