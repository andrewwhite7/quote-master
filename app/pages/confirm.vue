<script setup lang="ts">
// Google sign-in lands here. The Supabase client finishes the sign-in from the
// URL on load; we wait for the session, check team membership, and continue.
import { initStore, resumeAfterFailedSignIn, suspendForSignIn } from '~/composables/useStore'

definePageMeta({ layout: false, colorMode: 'light' })

const supabase = useSupabaseClient()
const { load, session, signOut } = useSession()
const route = useRoute()
const router = useRouter()
const message = ref('Signing you in…')

onMounted(async () => {
  const oauthError = route.query.error_description || route.query.error
  if (oauthError) return fail(String(oauthError))

  // One-time sign-in token made on the server (QA sign-in and dev quick login).
  // Removed from the address bar first, so it isn't left in history.
  const tokenHash = String(route.query.token_hash ?? '')
  if (tokenHash && route.query.type === 'magiclink') {
    history.replaceState(null, '', '/confirm')
    suspendForSignIn()
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' })
    if (error) { resumeAfterFailedSignIn(); return fail(error.message) }
  }
  const code = String(route.query.code ?? '')
  if (code) {
    const { data: existing } = await supabase.auth.getSession()
    if (!existing.session) {
      const { error } = await supabase.auth.exchangeCodeForSession(code)
      if (error && !/already|used/i.test(error.message)) return fail(error.message)
    }
  }

  const m = await load()
  if (!m) {
    await signOut()
    return fail(session.error || 'This Google account is not on a team. Ask your admin to add your email, or sign in with an email code.')
  }
  await initStore(m)
  const next = String(route.query.next ?? '/')
  router.replace(next.startsWith('/') && !next.startsWith('//') ? next : '/')
})

function fail(msg: string) {
  const friendly = /signups not allowed|not allowed for this instance/i.test(msg)
    ? 'This Google account is not on a team. Ask your admin to add your email, then try again.'
    : msg
  router.replace({ path: '/login', query: { error: friendly } })
}
</script>

<template>
  <div class="page empty" style="padding-top:30vh">
    <p class="muted">{{ message }}</p>
  </div>
</template>
