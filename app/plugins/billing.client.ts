import { billingAccessDecision, isUngatedPath } from '~/utils/billingAccess'

// Re-check access when the app comes back to the foreground and about once a
// minute. Route middleware only runs on navigation, so a company whose
// subscription ended while a screen was open would otherwise keep that screen.
export default defineNuxtPlugin({
  name: 'billing',
  dependsOn: ['session'],
  setup() {
    const { session } = useSession()
    const billing = useCompanyBilling()

    async function check() {
      const member = session.member
      if (!member || (typeof navigator !== 'undefined' && navigator.onLine === false)) return
      const path = location.pathname
      if (isUngatedPath(path)) return
      const read = await billing.read(member.orgId, true)
      const ok = billingAccessDecision(read, billing.cached(member.orgId))
      if (!ok && path !== '/billing') await navigateTo('/billing')
      if (ok && path === '/billing') await navigateTo('/')
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void check()
    })
    setInterval(() => void check(), 60_000)
  },
})
