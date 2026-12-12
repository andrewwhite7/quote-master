// Everything except customer links and the sign-in screens needs a signed-in
// team member. Uses the cached membership, so it works offline.
const PUBLIC = ['/view', '/s', '/pay', '/sms-privacy', '/privacy', '/login', '/confirm']

export default defineNuxtRouteMiddleware((to) => {
  const { session } = useSession()
  const isPublic = PUBLIC.some((p) => to.path === p || to.path.startsWith(p + '/'))
  if (!session.member && !isPublic) return navigateTo({ path: '/login', query: to.fullPath !== '/' ? { next: to.fullPath } : {} })
  if (session.member && to.path === '/login') return navigateTo('/')
})
