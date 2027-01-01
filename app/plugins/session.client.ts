// Before the first screen renders: find out who's signed in and which
// company they're on, and open that company's local data. Customer links
// (/view) skip all of this; they never need an account.
//
// A device that has signed in before opens straight away with the membership
// it last confirmed (as it already does offline), and checks with the server
// in the background: waiting for the token refresh and the membership lookup
// left pages blank for up to ~10 seconds on a slow connection. If the server
// says the person is signed out or no longer on the team, they go to sign-in.
import { initStore, closeStore } from '~/composables/useStore'
import { cachedMembership, isUserSigningOut } from '~/composables/useSession'
import { readCachedMemberships } from '~/utils/orgSession'
import { isSignInLanding } from '~/utils/signInLanding'
import { authHostUnreachable } from '~/utils/boundedFetch'
import { shouldWipeOnSignedOut } from '~/utils/signedOut'
import {
  DEAD_SESSION_MESSAGE,
  beginDeadSessionHandle,
  clearDeadRefresh,
  deadRefreshSeen,
  listenDeadSession,
  releaseDeadSessionHandle,
  rememberDeadSessionNotice,
  clearDeadSessionNotice,
} from '~/utils/deadSession'

export default defineNuxtPlugin({
  name: 'session',
  dependsOn: ['supabase'],
  async setup() {
    const { load, session, signOut } = useSession()
    const supabase = useSupabaseClient()
    const publicPage = () => location.pathname.startsWith('/view') || location.pathname.startsWith('/s/') || location.pathname.startsWith('/pay/') || location.pathname.startsWith('/c/') || location.pathname.startsWith('/sms-privacy') || location.pathname.startsWith('/privacy')

    const landing = () => isSignInLanding(location.pathname, location.search)

    let refreshing = false
    async function refreshMembership() {
      if (refreshing || !navigator.onLine || publicPage() || landing()) return
      refreshing = true
      try {
        const m = await load()
        if (m) await initStore(m)
        else {
          closeStore(!deadRefreshSeen())
          // Signed in with no team yet: setup wizard. Signed out: sign-in.
          const { data } = await supabase.auth.getSession()
          const here = location.pathname
          const sess = useSession()
          if (data.session && sess.session.error) {
            const msg = sess.session.error
            await sess.signOut()
            await navigateTo({ path: '/login', query: { error: msg } })
          } else if (data.session) {
            if (!here.startsWith('/onboarding') && !here.startsWith('/signup') && !here.startsWith('/login')) await navigateTo('/onboarding')
          } else if (!here.startsWith('/login') && !here.startsWith('/signup')) await navigateTo('/login')
        }
      } finally {
        refreshing = false
      }
    }

    async function handleDeadSession() {
      if (publicPage() || landing()) return
      if (!beginDeadSessionHandle()) return
      // Another tab may have rotated the refresh token. Give that write a
      // moment to land: TOKEN_REFRESHED clears the dead flag.
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (!deadRefreshSeen()) {
        releaseDeadSessionHandle()
        return
      }
      try {
        await supabase.auth.stopAutoRefresh()
      } catch { /* older clients */ }
      closeStore(false)
      await signOut({ keepLocalWork: true })
      rememberDeadSessionNotice()
      // A failed refresh can already have sent this tab to /login with no
      // message. Put the session-expired text on the address either way.
      if (!location.pathname.startsWith('/signup')) {
        await navigateTo({ path: '/login', query: { error: DEAD_SESSION_MESSAGE } })
      }
    }

    listenDeadSession(() => { void handleDeadSession() })
    // The Supabase plugin can refresh before this listener exists. A dead
    // token rejected during that first refresh must still sign the tab out.
    if (deadRefreshSeen()) void handleDeadSession()

    // /confirm with a sign-in token starts the store itself once the session is
    // the new person's. Starting the cached one here would sync under their token.
    if (!publicPage() && !landing()) {
      const cached = cachedMembership()
      if (cached) {
        session.member = cached
        const cachedMemberships = readCachedMemberships().filter((m) => m.userId === cached.userId)
        session.memberships = cachedMemberships.length ? cachedMemberships : [cached]
        await initStore(cached)
        void refreshMembership()
      } else {
        const m = await load()
        if (m) await initStore(m)
      }
    }
    session.ready = true

    const onVisible = () => { if (document.visibilityState === 'visible') void refreshMembership() }
    document.addEventListener('visibilitychange', onVisible)
    addEventListener('focus', refreshMembership)
    addEventListener('online', refreshMembership)
    setInterval(refreshMembership, 10_000)

    supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        clearDeadRefresh()
        if (event === 'SIGNED_IN') clearDeadSessionNotice()
        try { void supabase.auth.startAutoRefresh() } catch { /* older clients */ }
        return
      }
      if (event !== 'SIGNED_OUT') return
      // A blocked refresh used to be reported as a bad token, which signed the
      // client out and wiped this device. Only a real sign-out, or a sign-out
      // while the host was reachable, clears the company's local data.
      // A dead refresh token keeps unsynced work for the next sign-in.
      if (shouldWipeOnSignedOut(isUserSigningOut(), authHostUnreachable(), deadRefreshSeen())) closeStore(true)
      else closeStore(false)
    })
  },
})
