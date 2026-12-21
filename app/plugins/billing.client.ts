import { billingAccessConfirmed, billingAccessDecision, isUngatedPath } from '~/utils/billingAccess'

// Re-check access when the app comes back to the foreground and about once a
// minute. Route middleware only runs on navigation, so a company whose
// subscription ended while a screen was open would otherwise keep that screen.
export default defineNuxtPlugin({
  name: 'billing',
  dependsOn: ['session'],
  setup() {
    const { session } = useSession()
    const billing = useCompanyBilling()
    const route = useRoute()

    async function check() {
      const member = session.member
      if (!member || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
      const pathBefore = route.path || location.pathname
      if (isUngatedPath(pathBefore)) return
      const read = await billing.read(member.orgId, true)
      // Read the path after the await: navigation during the request must not
      // send the user based on a stale location.
      const path = route.path || location.pathname
      if (isUngatedPath(path)) return
      const cached = billing.cached(member.orgId)
      const ok = billingAccessDecision(read, cached)
      const confirmed = billingAccessConfirmed(read, cached)
      if (!ok && path !== '/billing') await navigateTo('/billing')
      if (confirmed && path === '/billing') await navigateTo('/')
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void check()
    })
    setInterval(() => void check(), 60_000)
  },
})
