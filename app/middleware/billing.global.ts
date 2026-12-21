import { billingAccessConfirmed, billingAccessDecision, billingGateTarget, isUngatedPath } from '~/utils/billingAccess'
import { isNativeApp } from '~/utils/nativeApp'

// Comped, active, and trialing companies use the app. past_due is allowed
// during the grace period. Everyone else goes to /billing. On the web that
// page is the paywall. On native it is the status screen, not checkout.
// Sign-in, customer links, and /billing itself stay reachable. The webhook
// is a server route, not a page, so it is not part of this check.
export default defineNuxtRouteMiddleware(async (to) => {
  if (import.meta.server) return
  if (isUngatedPath(to.path)) return
  const { session } = useSession()
  const member = session.member
  if (!member) return
  const billing = useCompanyBilling()
  const read = await billing.read(member.orgId)
  const cached = billing.cached(member.orgId)
  const ok = billingAccessDecision(read, cached)
  const confirmed = billingAccessConfirmed(read, cached)
  const target = billingGateTarget(to.path, ok, isNativeApp(), confirmed)
  if (target) return navigateTo(target)
})
