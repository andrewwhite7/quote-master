// Everything except customer links and the sign-in screens needs a signed-in
// team member. Uses the cached membership, so it works offline.
//
// /signup is public. /onboarding needs a Supabase session but NOT a team
// membership (the page itself sends members to Today; see utils/onboardingRoute).

import { queryOrgId } from '~/utils/orgSession'
import { springCalculatorRedirect } from '~/utils/trade'

const PUBLIC = ['/view', '/s', '/pay', '/c', '/sms-privacy', '/privacy', '/login', '/confirm', '/signup']

export default defineNuxtRouteMiddleware(async (to) => {
  const { session, load, switchOrg } = useSession()
  const isPublic = PUBLIC.some((p) => to.path === p || to.path.startsWith(p + '/'))
  if (to.path === '/onboarding') {
    const { data } = await useSupabaseClient().auth.getSession()
    const target = onboardingGuard(!!data.session, session.member)
    return target ? navigateTo(target) : undefined
  }
  // A blocked Supabase host has its own retry screen. Sending them to sign-in
  // would look like a blank or broken login, and the form cannot succeed.
  if (!session.member && session.reachError) return
  if (!session.member && !isPublic) return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { next: to.fullPath } : {} })
  if (session.member && (to.path === '/login' || to.path === '/signup')) {
    const org = queryOrgId(to.query.org)
    if (org && session.member.orgId !== org) {
      if (!session.memberships.some((m) => m.orgId === org)) await load({ preferredOrgId: org })
      if (session.memberships.some((m) => m.orgId === org)) await switchOrg(org)
    }
    return navigateTo('/')
  }
  const reportsHome = techReportsRedirect(to.path, session.member?.role)
  if (reportsHome) return navigateTo(reportsHome)
  const tuneUpHome = techTuneUpRedirect(to.path, session.member?.role)
  if (tuneUpHome) return navigateTo(tuneUpHome)
  const springHome = springCalculatorRedirect(to.path, session.member?.trade)
  if (springHome) return navigateTo(springHome)
})
