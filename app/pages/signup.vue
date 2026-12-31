<script setup lang="ts">
// Start a company: email code or Google. The only place that creates sign-in
// accounts (shouldCreateUser: true); /login never does. After sign-in everyone
// without a team continues to /onboarding (utils/onboardingRoute).
import { Browser } from '@capacitor/browser'
import { resumeAfterFailedSignIn, suspendForSignIn } from '~/composables/useStore'
import { isAppleCancel, requestNativeApple } from '~/utils/appleSignIn'
import { isNativeApp, purchaseUiAllowed } from '~/utils/nativeApp'
import { useFinishSignIn } from '~/composables/useFinishSignIn'
import { cameFromGarageDoors, rememberSignupTradeHint } from '~/utils/trade'

definePageMeta({ layout: false, colorMode: 'light' })

const supabase = useSupabaseClient()
const finishSignIn = useFinishSignIn()

const initialEmail = useRoute().query.email
const email = ref(typeof initialEmail === 'string' ? initialEmail.trim() : '')
const code = ref('')
const step = ref<'email' | 'code'>('email')
const busy = ref(false)
const error = ref('')
const codeInput = ref<HTMLInputElement>()
const native = computed(() => isNativeApp())
const appleEnabled = ['true', '1'].includes(String(useRuntimeConfig().public.appleSignIn))
const online = ref(navigator.onLine)
onMounted(() => {
  addEventListener('online', () => (online.value = true))
  addEventListener('offline', () => (online.value = false))
  const q = useRoute().query
  rememberSignupTradeHint(cameFromGarageDoors({
    referrer: document.referrer,
    search: location.search,
    utmSource: typeof q.utm_source === 'string' ? q.utm_source : '',
    utmMedium: typeof q.utm_medium === 'string' ? q.utm_medium : '',
    utmCampaign: typeof q.utm_campaign === 'string' ? q.utm_campaign : '',
    utmContent: typeof q.utm_content === 'string' ? q.utm_content : '',
    from: typeof q.from === 'string' ? q.from : '',
  }))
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
  if (addr !== email.value.trim().toLowerCase()) return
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
  await finish()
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

// Sign in with Apple (Guideline 4.8). Off until NUXT_PUBLIC_APPLE_SIGN_IN is set.
// Native: Apple sheet, then signInWithIdToken. Web: OAuth redirect to /confirm,
// which sends a user with no team to /onboarding.
async function apple() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  if (!native.value) {
    const { error: e } = await supabase.auth.signInWithOAuth({ provider: 'apple', options: { redirectTo: `${location.origin}/confirm` } })
    if (e) { busy.value = false; error.value = e.message }
    return
  }
  let token: Awaited<ReturnType<typeof requestNativeApple>>
  try {
    token = await requestNativeApple()
  } catch (err) {
    busy.value = false
    if (isAppleCancel(err)) return
    console.error('[signup] apple start', err instanceof Error ? err.message : err)
    error.value = 'Couldn’t sign up with Apple. Try again, or use an email code.'
    return
  }
  if (!token.idToken) {
    busy.value = false
    error.value = 'Couldn’t sign up with Apple. Try again, or use an email code.'
    return
  }
  suspendForSignIn()
  let failure: string | null = null
  try {
    const { error: e } = await supabase.auth.signInWithIdToken({ provider: 'apple', token: token.idToken, nonce: token.raw })
    if (e) failure = e.message || 'Could not sign up with Apple.'
    else if (token.fullName) await supabase.auth.updateUser({ data: { full_name: token.fullName } }).catch(() => {})
  } catch (err) {
    failure = err instanceof Error && err.message ? err.message : 'Could not sign up. Check your connection and try again.'
  }
  if (failure !== null) {
    resumeAfterFailedSignIn()
    busy.value = false
    error.value = /signups not allowed|not allowed for this instance/i.test(failure) ? 'Sign-ups are not open yet. Ask us to add you.' : failure
    return
  }
  await finish()
}

async function finish() {
  const message = await finishSignIn()
  busy.value = false
  if (message) {
    error.value = message
    step.value = 'email'
  }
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
      <p class="muted sub">Quotes, pricebook and jobs for your service business, ready in about 3 minutes.</p>
      <p v-if="!online" class="err" role="alert" data-testid="offline">You’re offline. Connect to the internet to sign up.</p>

      <form v-if="step === 'email'" @submit.prevent="sendCode">
        <label class="field">
          <span>Work email</span>
          <input id="signup-email" v-model="email" class="input" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@email.com" data-testid="signup-email" :aria-invalid="step === 'email' && error ? 'true' : undefined" :aria-describedby="step === 'email' && error ? 'signup-error' : undefined">
        </label>
        <button class="btn primary block big" :disabled="!validEmail || busy || !online">{{ busy ? 'Sending…' : 'Email me a code' }}</button>
      </form>

      <form v-else @submit.prevent="verify">
        <p class="sent">We emailed a code to <strong>{{ email }}</strong>. It can take a minute; check spam if it doesn't show up.</p>
        <label class="field">
          <span>Code</span>
          <input id="signup-code" ref="codeInput" v-model="code" class="input code" size="1" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="••••••••" data-testid="signup-code" :aria-invalid="step === 'code' && error ? 'true' : undefined" :aria-describedby="step === 'code' && error ? 'signup-error' : undefined">
        </label>
        <button class="btn primary block big" :disabled="!codeOk || busy">{{ busy ? 'Checking…' : 'Continue' }}</button>
        <div class="row" style="justify-content:space-between;margin-top:6px">
          <button type="button" class="btn ghost sm" @click="step = 'email'">Use another email</button>
          <button type="button" class="btn ghost sm" :disabled="busy" @click="sendCode">Send a new code</button>
        </div>
      </form>

      <p v-if="error" id="signup-error" class="err" role="alert">{{ error }}</p>

      <template v-if="step === 'email'">
        <div class="or"><span>or</span></div>
        <button class="btn block big google" :disabled="busy || !online" @click="google">
          <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
          Continue with Google
        </button>
        <button v-if="appleEnabled" class="apple-btn" type="button" :disabled="busy || !online" @click="apple">
          <svg viewBox="0 0 814 1000" width="18" height="22" aria-hidden="true"><path fill="currentColor" d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" /></svg>
          Continue with Apple
        </button>
      </template>
      <p v-if="step === 'email' && purchaseUiAllowed()" class="fine" data-testid="trial-line">
        14-day free trial, $99/mo after. Card required to start. <NuxtLink to="/privacy" class="link">Privacy</NuxtLink>
      </p>
      <p class="fine" data-testid="export-anytime">Export all your data anytime.</p>
      <p class="fine" data-testid="joining-line">Joining a team? Ask your owner or admin to invite the email you sign in with.</p>
      <NuxtLink to="/login" class="pw-link" data-testid="to-login">Already have an account? Sign in</NuxtLink>
    </div>
  </div>
</template>

<style scoped>
.login {
  min-height: 100vh; min-height: 100dvh; display: grid; align-items: center; justify-items: stretch;
  padding: calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);
  background:
    repeating-linear-gradient(180deg, transparent 0 46px, rgba(255, 255, 255, .035) 46px 48px),
    linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
}
.box { width: min(100%, 400px); min-width: 0; margin-inline: auto; background: var(--color-surface); border-radius: 24px; padding: 32px 24px 24px; box-shadow: var(--qm-shadow-lg); }
.logo { display: block; margin: 0 auto 14px; border-radius: var(--qm-radius-lg); }
h1 { text-align: center; font-size: var(--qm-text-2xl); font-weight: 800; }
.sub { text-align: center; margin: 4px 0 24px; }
form { display: grid; gap: 14px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.row { width: 100%; min-width: 0; max-width: 100%; flex-wrap: wrap; }
.field { display: block; width: 100%; max-width: 100%; min-width: 0; }
.sent, .sent strong { max-width: 100%; overflow-wrap: anywhere; }
.big { min-height: 52px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
.code { width: 100%; min-width: 0; max-width: 100%; font-size: var(--qm-text-2xl); letter-spacing: 0.08em; text-align: center; font-variant-numeric: tabular-nums; }
.sent { margin: 0; color: var(--ink-2); line-height: 1.45; }
.err { margin: 14px 0 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; font-size: var(--text-md); line-height: 1.4; }
.or { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: var(--ink-3); font-size: var(--qm-text-sm); }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.google { gap: 10px; }
/* Apple HIG: black button, white glyph and text, 52px tall, same radius as Google. */
.apple-btn {
  display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
  min-height: 52px; margin-top: 10px; border: 0; border-radius: var(--qm-radius-lg);
  background: #000; color: #fff; font-size: var(--qm-text-lg); font-weight: 600;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
}
.apple-btn:disabled { opacity: .6 }
.fine { margin: 14px 0 0; text-align: center; color: var(--ink-3); font-size: var(--qm-text-sm); line-height: 1.45; }
.fine .link { display: inline-flex; align-items: center; min-height: 44px; min-width: 44px; padding: 0 8px; text-decoration: underline; }
.pw-link { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 44px; margin-top: 8px; padding: 8px; color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 500; }
</style>
