// Everything except customer links and the sign-in screens needs a signed-in
// team member. Uses the cached membership, so it works offline.
//
// /signup is public. /onboarding needs a Supabase session but NOT a team
// membership (the page itself sends members to Today; see utils/onboardingRoute).
import { isNativeApp } from '~/utils/nativeApp'

const PUBLIC = ['/view', '/s', '/pay', '/sms-privacy', '/privacy', '/login', '/confirm', '/signup']

export default defineNuxtRouteMiddleware(async (to) => {
  const { session } = useSession()
  const isPublic = PUBLIC.some((p) => to.path === p || to.path.startsWith(p + '/'))
  // Native apps are sign-in only: no self-serve signup or setup wizard.
  if (isNativeApp() && (to.path === '/signup' || (to.path === '/onboarding' && !session.member))) return navigateTo('/login')
  if (to.path === '/onboarding') {
    const { data } = await useSupabaseClient().auth.getSession()
    const target = onboardingGuard(!!data.session, session.member)
    return target ? navigateTo(target) : undefined
  }
  if (!session.member && !isPublic) return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { next: to.fullPath } : {} })
  if (session.member && (to.path === '/login' || to.path === '/signup')) return navigateTo('/')
})
