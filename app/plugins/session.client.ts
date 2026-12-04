// Before the first screen renders: find out who's signed in and which
// company they're on, and open that company's local data. Customer links
// (/view) skip all of this; they never need an account.
import { initStore, closeStore } from '~/composables/useStore'

export default defineNuxtPlugin({
  name: 'session',
  dependsOn: ['supabase'],
  async setup() {
    const { load, session } = useSession()
    const supabase = useSupabaseClient()
    const publicPage = () => location.pathname.startsWith('/view') || location.pathname.startsWith('/s/') || location.pathname.startsWith('/pay/') || location.pathname.startsWith('/sms-privacy')

    if (!publicPage()) {
      const m = await load()
      if (m) initStore(m)
    }
    session.ready = true

    let refreshing = false
    async function refreshMembership() {
      if (refreshing || !navigator.onLine || publicPage()) return
      refreshing = true
      try {
        const m = await load()
        if (m) initStore(m)
        else {
          closeStore(true)
          if (!location.pathname.startsWith('/login')) await navigateTo('/login')
        }
      } finally {
        refreshing = false
      }
    }

    const onVisible = () => { if (document.visibilityState === 'visible') void refreshMembership() }
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('focus', refreshMembership)
    addEventListener('online', refreshMembership)
    setInterval(refreshMembership, 10_000)

    supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') closeStore(true)
    })
  },
})
