import { billingAccessDecision, isUngatedPath } from '~/utils/billingAccess'

// Comped, active, and trialing companies use the app. past_due is allowed
// during the grace period. Everyone else goes to /billing. Sign-in, customer
// links, and /billing itself stay reachable. The webhook is a server route,
// not a page, so it is not part of this check.
export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return
  if (isUngatedPath(to.path)) return
  const { session } = useSession()
  const member = session.member
  if (!member) return
  const billing = useCompanyBilling()
  const read = await billing.read(member.orgId)
  const ok = billingAccessDecision(read, billing.cached(member.orgId))
  if (!ok && to.path !== '/billing') return navigateTo('/billing')
  if (ok && to.path === '/billing') return navigateTo('/')
})
