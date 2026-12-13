<script setup lang="ts">
// Start a company: email code or Google. The only place that creates sign-in
// accounts (shouldCreateUser: true); /login never does. After sign-in everyone
// without a team continues to /onboarding (utils/onboardingRoute).
import { Browser } from '@capacitor/browser'
import { endSignIn, initStore, resumeAfterFailedSignIn, suspendForSignIn } from '~/composables/useStore'
import { isNativeApp, purchaseUiAllowed } from '~/utils/nativeApp'
import { afterSignInRoute } from '~/utils/onboardingRoute'

definePageMeta({ layout: false, colorMode: 'light' })

const supabase = useSupabaseClient()
const { load } = useSession()
const router = useRouter()

const email = ref('')
const code = ref('')
const step = ref<'email' | 'code'>('email')
const busy = ref(false)
const error = ref('')
const codeInput = ref<HTMLInputElement>()
const native = computed(() => isNativeApp())
const online = ref(navigator.onLine)
onMounted(() => {
  addEventListener('online', () => (online.value = true))
  addEventListener('offline', () => (online.value = false))
})

/** Custom scheme return for Google OAuth from the system browser (see docs/MOBILE.md). */
const NATIVE_OAUTH_REDIRECT = 'com.squatchflow.app://confirm'

const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()))
const digits = computed(() => code.value.replace(/\D/g, ''))
const codeOk = computed(() => digits.value.length >= 6 && digits.value.length <= 10)

async function sendCode() {
  if (!validEmail.value || busy.value) return
  busy.value = true
  error.value = ''
  const addr = email.value.trim().toLowerCase()
  const { error: e } = await supabase.auth.signInWithOtp({ email: addr, options: { shouldCreateUser: true } })
  busy.value = false
  if (e) {
    error.value = /rate limit|seconds/i.test(e.message) ? 'Too many tries. Wait a minute and try again.'
      : /signups not allowed|not allowed/i.test(e.message) ? 'Sign-ups are not open yet. Ask us to add you.' : e.message
    return
  }
  step.value = 'code'
  code.value = ''
  nextTick(() => codeInput.value?.focus())
}

async function verify() {
  if (!codeOk.value || busy.value) return
  busy.value = true
  error.value = ''
  suspendForSignIn()
  let failure: string | null = null
  try {
    const { error: e } = await supabase.auth.verifyOtp({ email: email.value.trim().toLowerCase(), token: digits.value, type: 'email' })
    if (e) failure = /expired|invalid/i.test(e.message) ? 'That code is wrong or expired. Check the newest email, or send a new code.' : (e.message || 'Could not sign up.')
  } catch (e) {
    failure = e instanceof Error && e.message ? e.message : 'Could not sign up. Check your connection and try again.'
  }
  if (failure !== null) {
    resumeAfterFailedSignIn()
    busy.value = false
    error.value = failure
    return
  }
  let m: Awaited<ReturnType<typeof load>>
  try { m = await load() } finally { endSignIn() }
  busy.value = false
  if (m) await initStore(m)
  router.replace(afterSignInRoute(m))
}

async function google() {
  busy.value = true
  error.value = ''
  if (native.value) {
    const { data, error: e } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: NATIVE_OAUTH_REDIRECT, skipBrowserRedirect: true },
    })
    if (e || !data.url) { busy.value = false; error.value = 'Couldn’t start Google sign-up. Try again, or use an email code.'; return }
    try { await Browser.open({ url: data.url }) } catch { error.value = 'Couldn’t open the browser. Try again, or use an email code.' }
    busy.value = false
    return
  }
  const { error: e } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: `${location.origin}/confirm` } })
  if (e) { busy.value = false; error.value = e.message }
}

watch(code, (v, old) => {
  const added = v.replace(/\D/g, '').length - (old ?? '').replace(/\D/g, '').length
  if (added >= 6 && codeOk.value) verify()
})
</script>

<template>
  <div class="login">
    <div class="box">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <h1>Start your company</h1>
      <p class="muted sub">Quotes, pricebook and jobs for your garage door business. Ready in about 3 minutes.</p>
      <p v-if="!online" class="err" role="alert" data-testid="offline">You’re offline. Connect to the internet to sign up.</p>

      <form v-if="step === 'email'" @submit.prevent="sendCode">
        <label class="field">
          <span>Work email</span>
          <input v-model="email" class="input" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@email.com" data-testid="signup-email">
        </label>
        <button class="btn primary block big" :disabled="!validEmail || busy || !online">{{ busy ? 'Sending…' : 'Email me a sign-up code' }}</button>
      </form>

      <form v-else @submit.prevent="verify">
        <p class="sent">We emailed a code to <strong>{{ email }}</strong>. It can take a minute; check spam if it doesn't show up.</p>
        <label class="field">
          <span>Code</span>
          <input ref="codeInput" v-model="code" class="input code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="••••••••" data-testid="signup-code">
        </label>
        <button class="btn primary block big" :disabled="!codeOk || busy">{{ busy ? 'Checking…' : 'Continue' }}</button>
        <div class="row" style="justify-content:space-between;margin-top:6px">
          <button type="button" class="btn ghost sm" @click="step = 'email'">Use another email</button>
          <button type="button" class="btn ghost sm" :disabled="busy" @click="sendCode">Send a new code</button>
        </div>
      </form>

      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <template v-if="step === 'email'">
        <div class="or"><span>or</span></div>
        <button class="btn block big google" :disabled="busy || !online" @click="google">
          <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
          Continue with Google
        </button>
        <!-- Sign in with Apple slot: #271 adds its button here. -->
      </template>
      <p v-if="step === 'email' && purchaseUiAllowed()" class="fine" data-testid="trial-line">
        14-day free trial, $99/mo after. Card required to start. <NuxtLink to="/privacy" class="link">Privacy</NuxtLink>
      </p>
      <p class="fine" data-testid="joining-line">Joining a team? Ask your owner or admin to invite the email you sign in with.</p>
      <NuxtLink to="/login" class="pw-link" data-testid="to-login">Already have an account? Sign in</NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.login {
  min-height: 100vh; min-height: 100dvh; display: grid; place-items: center;
  padding: calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);
  background:
    repeating-linear-gradient(180deg, transparent 0 46px, rgba(255, 255, 255, .035) 46px 48px),
    linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
}
.box { width: 100%; max-width: 400px; background: var(--color-surface); border-radius: 24px; padding: 32px 24px 24px; box-shadow: var(--qm-shadow-lg); }
.logo { display: block; margin: 0 auto 14px; border-radius: var(--qm-radius-lg); }
h1 { text-align: center; font-size: var(--qm-text-2xl); font-weight: 800; }
.sub { text-align: center; margin: 4px 0 24px; }
form { display: grid; gap: 14px; }
.big { min-height: 52px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
.code { font-size: var(--qm-text-3xl); letter-spacing: 6px; text-align: center; font-variant-numeric: tabular-nums; }
.sent { margin: 0; color: var(--ink-2); line-height: 1.45; }
.err { margin: 14px 0 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; font-size: var(--text-md); line-height: 1.4; }
.or { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: var(--ink-3); font-size: var(--qm-text-sm); }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.google { gap: 10px; }
.fine { margin: 14px 0 0; text-align: center; color: var(--ink-3); font-size: var(--qm-text-sm); line-height: 1.45; }
.fine .link { text-decoration: underline; }
.pw-link { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 44px; margin-top: 8px; padding: 8px; color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 500; }
</style>
