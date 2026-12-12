import type { H3Event } from 'h3'

/** Owner or admin of the company, or 401/403. Techs never reach Stripe settings. */
export async function requireStripeManager(event: H3Event, orgId: unknown) {
  if (!isUuid(orgId)) throw createError({ statusCode: 400, statusMessage: 'Missing company' })
  const c = await caller(event, orgId)
  if (c.role !== 'owner' && c.role !== 'admin') throw createError({ statusCode: 403, statusMessage: 'Only owners and admins can manage online payments' })
  return { ...c, orgId }
}
