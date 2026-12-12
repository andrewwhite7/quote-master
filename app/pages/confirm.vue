<script lang="ts">
// Sign-in tokens this page has already handled. Starting the store bumps
// storeGen, which re-mounts this page while it is still waiting; route.query
// still holds the token then, so a second run would spend the one-time token
// again (refused), suspend the store that just started and leave the next page
// without one. Module scope survives the re-mount.
const handledTokens = new Set<string>()
</script>

<script setup lang="ts">
// Google sign-in lands here. The Supabase client finishes the sign-in from the
// URL on load; we wait for the session, check team membership, and continue.
import { afterSignInRoute } from '~/utils/onboardingRoute'
import { endSignIn, initStore, resumeAfterFailedSignIn, suspendForSignIn } from '~/composables/useStore'

definePageMeta({ layout: false, colorMode: 'light' })

const supabase = useSupabaseClient()
const { load, session, signOut } = useSession()
const route = useRoute()
const router = useRouter()
const message = ref('Signing you in…')

onMounted(async () => {
  const landingKey = String(route.query.token_hash ?? '') || String(route.query.code ?? '')
  if (landingKey) {
    if (handledTokens.has(landingKey)) return
    handledTokens.add(landingKey)
  }
  const oauthError = route.query.error_description || route.query.error
  if (oauthError) return fail(String(oauthError))

  // One-time sign-in token made on the server (QA sign-in and dev quick login).
  // Removed from the address bar first, so it isn't left in history.
  const tokenHash = String(route.query.token_hash ?? '')
  if (tokenHash && route.query.type === 'magiclink') {
    history.replaceState(null, '', '/confirm')
    suspendForSignIn()
    // A thrown error (network) is handled like a refused token: say so and
    // put the previous person's store back.
    let verifyError: string | null = null
    try {
      const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })
      verifyError = error ? (error.message || 'Could not sign in.') : null
    } catch (e) {
      verifyError = e instanceof Error && e.message ? e.message : 'Could not sign in. Check your connection and try again.'
    }
    if (verifyError !== null) { resumeAfterFailedSignIn(); return fail(verifyError) }
  }
  const code = String(route.query.code ?? '')
  if (code) {
    // The code swaps the session too. Stop any store the page load started.
    suspendForSignIn()
    try {
      const { data: existing } = await supabase.auth.getSession()
      if (!existing.session) {
        const { error } = await supabase.auth.exchangeCodeForSession(code)
        if (error && !/already|used/i.test(error.message)) { resumeAfterFailedSignIn(); return fail(error.message) }
      }
    } catch (e) {
      resumeAfterFailedSignIn()
      return fail(e instanceof Error && e.message ? e.message : 'Could not sign in. Check your connection and try again.')
    }
  }

  let m: Awaited<ReturnType<typeof load>>
  try {
    m = await load()
  } finally {
    // The new session is in place (or the lookup failed). Either way a store may start.
    endSignIn()
  }
  // No team yet: the self-serve setup wizard (never a dead end).
  if (!m && session.error) {
    const msg = session.error
    await signOut()
    return fail(msg)
  }
  if (!m) return void router.replace('/onboarding')
  await initStore(m)
  router.replace(afterSignInRoute(m, route.query.next))
})

function fail(msg: string) {
  const friendly = /signups not allowed|not allowed for this instance/i.test(msg)
    ? 'Sign-ups are not open yet. Ask your admin to add your email, then try again.'
    : msg
  router.replace({ path: '/login', query: { error: friendly } })
}
</script>

<template>
  <div class="page empty" style="padding-top:30vh">
    <p class="muted">{{ message }}</p>
  </div>
</template>
