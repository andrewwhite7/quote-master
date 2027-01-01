<script setup lang="ts">
// Sign in with an email code (works inside the iPhone home-screen app)
// Google, or Sign in with Apple. The email code here never creates an account
// (shouldCreateUser is false); new companies start at /signup.
import { Browser } from '@capacitor/browser'
import { resumeAfterFailedSignIn, suspendForSignIn } from '~/composables/useStore'
import { isNativeApp } from '~/utils/nativeApp'
import { isAppleCancel, requestNativeApple } from '~/utils/appleSignIn'
import { useFinishSignIn } from '~/composables/useFinishSignIn'
import { queryOrgId, signInQuery } from '~/utils/orgSession'
import { clearDeadSessionNotice, readDeadSessionNotice } from '~/utils/deadSession'

definePageMeta({ layout: false, colorMode: 'light' })

const supabase = useSupabaseClient()
const finishSignIn = useFinishSignIn()
const route = useRoute()

const email = ref(String(route.query.email ?? localStorage.getItem('qm.lastEmail') ?? ''))
const inviteOrg = computed(() => queryOrgId(route.query.org))
const code = ref('')
const password = ref('')
const step = ref<'email' | 'code' | 'password'>('email')
const busy = ref(false)
const error = ref(String(route.query.error ?? '') || readDeadSessionNotice())
watch(() => route.query.error, (value) => {
  if (typeof value === 'string' && value) error.value = value
})
const googleError = ref('')
const appleError = ref('')
const codeInput = ref<HTMLInputElement>()
const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone
const native = computed(() => isNativeApp())
// Off by default until the Apple provider is configured in Supabase (NUXT_PUBLIC_APPLE_SIGN_IN).
const appleEnabled = ['true', '1'].includes(String(useRuntimeConfig().public.appleSignIn))

/** Custom scheme return for Google OAuth from the system browser (see docs/MOBILE.md). */
const NATIVE_OAUTH_REDIRECT = 'com.squatchflow.app://confirm'

const validEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim()))
const passwordReady = computed(() => validEmail.value && password.value.length > 0)
const passwordEmailInput = ref<HTMLInputElement>()
const passwordInput = ref<HTMLInputElement>()
const showPw = ref(false)
const missingEmail = ref('')
watch([email, step], () => {
  if (missingEmail.value && (step.value !== 'email' || email.value.trim().toLowerCase() !== missingEmail.value)) {
    missingEmail.value = ''
    error.value = ''
  }
})
const shownError = computed(() => {
  if (!error.value || step.value !== 'password' || /email code/i.test(error.value)) return error.value
  const base = error.value.replace(/[. ]+$/, '')
  // Messages that already say "try again" only need the other way in.
  if (/try again/i.test(base)) return `${base}, or use an email code.`
  return `${base}. Try again or use an email code.`
})
const emailDescribedBy = computed(() => {
  if (missingEmail.value) return 'login-missing'
  if (step.value === 'email' && shownError.value) return 'login-error'
  return undefined
})
const codeDescribedBy = computed(() => (step.value === 'code' && shownError.value ? 'login-error' : undefined))
const passwordDescribedBy = computed(() => (step.value === 'password' && shownError.value ? 'login-error' : undefined))

function showPassword() {
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  showPw.value = false
  step.value = 'password'
  nextTick(() => (validEmail.value ? passwordInput : passwordEmailInput).value?.focus())
}

// Existing accounts only. signInWithPassword does not create a user, and this
// page never calls signUp or a password-reset flow.
async function signInWithPassword() {
  if (!passwordReady.value || busy.value) return
  busy.value = true
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  suspendForSignIn()
  const addr = email.value.trim().toLowerCase()
  let failure: string | null = null
  try {
    // Loaded here so this file's import block stays free for the native Google flow.
    const { passwordSignInMessage } = await import('~/utils/passwordSignIn')
    const { error: e } = await supabase.auth.signInWithPassword({ email: addr, password: password.value })
    if (e) failure = passwordSignInMessage(e.message, e.code ?? '')
  } catch (e) {
    failure = e instanceof Error && e.message ? e.message : 'Could not sign in. Check your connection and try again.'
  }
  if (failure !== null) {
    resumeAfterFailedSignIn()
    busy.value = false
    error.value = failure
    return
  }
  localStorage.setItem('qm.lastEmail', addr)
  await finish()
}

async function sendCode() {
  if (!validEmail.value || busy.value) return
  busy.value = true
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  missingEmail.value = ''
  const addr = email.value.trim().toLowerCase()
  const { error: e } = await supabase.auth.signInWithOtp({ email: addr, options: { shouldCreateUser: false } })
  busy.value = false
  if (addr !== email.value.trim().toLowerCase()) return
  if (e) {
    if (e.code === 'user_not_found' || /signups not allowed for otp|user not found/i.test(e.message)) {
      missingEmail.value = addr
      step.value = 'email'
      error.value = `No account exists for ${addr}. Sign up to get started.`
    } else {
      error.value = /rate limit|seconds/i.test(e.message) ? 'Too many tries. Wait a minute and try again.' : e.message
    }
    return
  }
  localStorage.setItem('qm.lastEmail', addr)
  step.value = 'code'
  code.value = ''
  nextTick(() => codeInput.value?.focus())
}

// Supabase decides the code length (this project sends 8 digits); accept 6–10.
const digits = computed(() => code.value.replace(/\D/g, ''))
const codeOk = computed(() => digits.value.length >= 6 && digits.value.length <= 10)

async function verify() {
  const token = digits.value
  if (!codeOk.value || busy.value) return
  busy.value = true
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  // Stop the signed-in person's sync before the session can change under it.
  suspendForSignIn()
  let failure: string | null = null
  try {
    const { error: e } = await supabase.auth.verifyOtp({ email: email.value.trim().toLowerCase(), token, type: 'email' })
    if (e) failure = /expired|invalid/i.test(e.message) ? 'That code is wrong or expired. Check the newest email, or send a new code.' : (e.message || 'Could not sign in.')
  } catch (e) {
    // A thrown error is a network problem, not a wrong code.
    failure = e instanceof Error && e.message ? e.message : 'Could not sign in. Check your connection and try again.'
  }
  if (failure !== null) {
    resumeAfterFailedSignIn()
    busy.value = false
    error.value = failure
    return
  }
  await finish()
}

async function finish() {
  const message = await finishSignIn(route.query.next, inviteOrg.value)
  busy.value = false
  if (message) {
    error.value = message
    step.value = 'email'
  } else {
    clearDeadSessionNotice()
  }
}

async function google() {
  busy.value = true
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  const next = String(route.query.next ?? '/')
  const confirmQuery = new URLSearchParams(signInQuery({ next, org: inviteOrg.value })).toString()
  // Google refuses OAuth inside the Capacitor WebView (disallowed_useragent).
  // Native: open the system browser and return via com.squatchflow.app://confirm
  // (handled by deepLinks.client.ts → /confirm). Web: normal redirect.
  if (native.value) {
    const { data, error: e } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${NATIVE_OAUTH_REDIRECT}?${confirmQuery}`,
        skipBrowserRedirect: true,
      },
    })
    if (e || !data.url) {
      busy.value = false
      console.error('[login] google start', e?.message)
      googleError.value = 'Couldn’t start Google sign-in. Try again, or use an email code.'
      return
    }
    try {
      await Browser.open({ url: data.url })
    } catch (err) {
      busy.value = false
      console.error('[login] google browser', err instanceof Error ? err.message : err)
      googleError.value = 'Couldn’t open the browser. Try again, or use an email code.'
      return
    }
    busy.value = false
    return
  }
  const { error: e } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: `${location.origin}/confirm?${confirmQuery}` },
  })
  if (e) { busy.value = false; error.value = e.message }
}

// Sign in with Apple. Native: the system sheet gives an identity token, which
// Supabase checks (signInWithIdToken) against the raw nonce. Web: normal OAuth
// redirect back to /confirm. Same membership rules as every other sign-in.
async function apple() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  googleError.value = ''
  appleError.value = ''
  const next = String(route.query.next ?? '/')
  const confirmQuery = new URLSearchParams(signInQuery({ next, org: inviteOrg.value })).toString()
  if (!native.value) {
    const { error: e } = await supabase.auth.signInWithOAuth({
      provider: 'apple',
      options: { redirectTo: `${location.origin}/confirm?${confirmQuery}` },
    })
    if (e) { busy.value = false; error.value = e.message }
    return
  }
  let idToken = ''
  let raw = ''
  let fullName: string | null = null
  try {
    ;({ idToken, raw, fullName } = await requestNativeApple())
  } catch (err) {
    busy.value = false
    if (isAppleCancel(err)) return
    console.error('[login] apple start', err instanceof Error ? err.message : err)
    appleError.value = 'Couldn’t sign in with Apple. Try again, or use an email code.'
    return
  }
  if (!idToken) {
    busy.value = false
    appleError.value = 'Couldn’t sign in with Apple. Try again, or use an email code.'
    return
  }
  suspendForSignIn()
  let failure: string | null = null
  try {
    const { error: e } = await supabase.auth.signInWithIdToken({ provider: 'apple', token: idToken, nonce: raw })
    if (e) failure = e.message || 'Could not sign in with Apple.'
    // Apple sends the name once. Keep it in the auth profile for later; never overwrite with nothing.
    else if (fullName) await supabase.auth.updateUser({ data: { full_name: fullName } }).catch(() => {})
  } catch (err) {
    failure = err instanceof Error && err.message ? err.message : 'Could not sign in. Check your connection and try again.'
  }
  if (failure !== null) {
    resumeAfterFailedSignIn()
    busy.value = false
    appleError.value = /signups not allowed|not allowed for this instance/i.test(failure)
      ? 'Sign-ups are not open yet. Ask us to add you.'
      : failure
    return
  }
  await finish()
}

// Paste or iPhone autofill ("From Mail") drops the whole code in at once:
// submit straight away. Typed codes submit with the button.
watch(code, (v, old) => {
  const added = v.replace(/\D/g, '').length - (old ?? '').replace(/\D/g, '').length
  if (added >= 6 && codeOk.value) verify()
})
</script>

<template>
  <div class="login">
    <div class="box">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <h1>SquatchFlow</h1>
      <p class="muted sub">Sign in to continue</p>
      <p v-if="route.query.deleted === '1'" class="deleted" role="status">Your account was deleted.</p>

      <form v-if="step === 'email'" @submit.prevent="sendCode">
        <label class="field">
          <span>Work email</span>
          <input id="login-email" v-model="email" class="input" type="email" inputmode="email" autocomplete="email" autocapitalize="off" placeholder="you@email.com" autofocus :aria-invalid="emailDescribedBy === 'login-error' ? 'true' : undefined" :aria-describedby="emailDescribedBy">
        </label>
        <p v-if="missingEmail" id="login-missing" class="note" role="status">No account exists for {{ missingEmail }}. Sign up to get started.</p>
        <p v-if="missingEmail" class="note-sub">Joining a team? Ask your admin to invite this email.</p>
        <NuxtLink v-if="missingEmail" :to="{ path: '/signup', query: { email: missingEmail, ...(inviteOrg ? { org: inviteOrg } : {}) } }" class="btn primary block big signup" data-testid="to-signup">Sign up</NuxtLink>
        <button class="btn block big" :class="missingEmail ? 'ghost' : 'primary'" :disabled="!validEmail || busy || !!missingEmail">{{ busy ? 'Sending…' : 'Email me a sign-in code' }}</button>
      </form>

      <form v-else-if="step === 'code'" @submit.prevent="verify">
        <p class="sent">We emailed a sign-in code to <strong>{{ email }}</strong>. It can take a minute; check spam if it doesn't show up.</p>
        <label class="field">
          <span>Code</span>
          <input id="login-code" ref="codeInput" v-model="code" class="input code" size="1" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="••••••••" :aria-invalid="codeDescribedBy ? 'true' : undefined" :aria-describedby="codeDescribedBy">
        </label>
        <button class="btn primary block big" :disabled="!codeOk || busy">{{ busy ? 'Checking…' : 'Sign in' }}</button>
        <div class="row" style="justify-content:space-between;margin-top:6px">
          <button type="button" class="btn ghost sm" @click="step = 'email'">Use another email</button>
          <button type="button" class="btn ghost sm" :disabled="busy" @click="sendCode">Send a new code</button>
        </div>
      </form>

      <form v-else @submit.prevent="signInWithPassword">
        <label class="field">
          <span>Work email</span>
          <input ref="passwordEmailInput" v-model="email" class="input" type="email" inputmode="email" autocomplete="username" autocapitalize="off" placeholder="you@email.com">
        </label>
        <div class="field">
          <label for="account-password">Password</label>
          <div class="pw-row">
            <input id="account-password" ref="passwordInput" v-model="password" class="input" :type="showPw ? 'text' : 'password'" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" :aria-invalid="passwordDescribedBy ? 'true' : undefined" :aria-describedby="passwordDescribedBy">
            <button type="button" class="pw-toggle" :aria-pressed="showPw" :aria-label="showPw ? 'Hide' : 'Show'" @click="showPw = !showPw">{{ showPw ? 'Hide' : 'Show' }}</button>
          </div>
        </div>
        <button class="btn primary block big" :disabled="!passwordReady || busy">{{ busy ? 'Signing in…' : 'Sign in' }}</button>
        <button type="button" class="btn ghost sm" @click="step = 'email'; password = ''; error = ''; googleError = ''">Use an email code</button>
      </form>

      <p v-if="shownError && !missingEmail" id="login-error" class="err" role="alert">{{ shownError }}</p>
      <div v-if="step === 'email'" class="or"><span>or</span></div>
      <button v-if="step === 'email'" class="btn block big google" :disabled="busy" @click="google">
        <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
        Continue with Google
      </button>
      <button v-if="step === 'email' && appleEnabled" class="apple-btn" type="button" :disabled="busy" @click="apple">
        <svg viewBox="0 0 814 1000" width="18" height="22" aria-hidden="true"><path fill="currentColor" d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" /></svg>
        Continue with Apple
      </button>
      <p v-if="step === 'email' && appleEnabled && appleError" class="err" role="alert">{{ appleError }}</p>
      <p v-if="step === 'email' && googleError" class="err" role="alert">{{ googleError }}</p>
      <p v-if="step === 'email' && (standalone || native)" class="muted hint">
        {{ native ? 'Google opens in your browser, then brings you back here.' : 'In the home-screen app, the email code is the most reliable way in.' }}
      </p>
      <button v-if="step === 'email'" type="button" class="pw-link" @click="showPassword">Have a password?</button>
      <NuxtLink v-if="step === 'email' && !missingEmail" :to="inviteOrg ? { path: '/signup', query: { org: inviteOrg } } : '/signup'" class="btn block big signup" data-testid="to-signup">Sign up</NuxtLink>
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
h1 { text-align: center; font-size: var(--qm-text-3xl); font-weight: 800; }
.sub { text-align: center; margin: 4px 0 24px; }
form { display: grid; gap: 14px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.row { width: 100%; min-width: 0; max-width: 100%; flex-wrap: wrap; }
.field { display: block; width: 100%; max-width: 100%; min-width: 0; }
.sent, .sent strong { max-width: 100%; overflow-wrap: anywhere; }
.big { min-height: 52px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
.code { width: 100%; min-width: 0; max-width: 100%; font-size: var(--qm-text-2xl); letter-spacing: 0.08em; text-align: center; font-variant-numeric: tabular-nums; }
.sent { margin: 0; color: var(--ink-2); line-height: 1.45; }
.err { margin: 14px 0 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; font-size: var(--text-md); line-height: 1.4; }
.note { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--info-soft); color: var(--info); font-weight: 600; font-size: var(--text-md); line-height: 1.4; }
.note-sub { margin: 0; color: var(--ink-2); font-size: var(--qm-text-sm); line-height: 1.45; }
.or { display: flex; align-items: center; gap: 12px; margin: 20px 0; color: var(--ink-3); font-size: var(--qm-text-sm); }
.or::before, .or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.google { gap: 10px; }
/* Apple HIG: black button (white glyph and text), at least 44px tall, same corner radius as the other buttons. */
.apple-btn {
  display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
  min-height: 52px; margin-top: 10px; border: 0; border-radius: var(--qm-radius-lg);
  background: #000; color: #fff; font-size: var(--qm-text-lg); font-weight: 600;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif;
}
.apple-btn:disabled { opacity: .6 }
.hint { font-size: var(--qm-text-sm); text-align: center; margin: 10px 0 0; }
.deleted { margin: -8px 0 16px; padding: 12px 14px; border-radius: var(--qm-radius-md); background: color-mix(in srgb, var(--color-success) 16%, var(--color-surface)); color: var(--ink); font-weight: 700; text-align: center; line-height: 1.4; }
.pw-link {
  display: flex; align-items: center; justify-content: center; width: 100%;
  min-height: 44px; margin-top: 4px; padding: 8px; border: 0; background: none;
  color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 500;
}
.field > label { display: block; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); margin: 0 0 6px 2px; }
.pw-row { display: flex; align-items: stretch; gap: 8px; }
.pw-row .input { flex: 1; min-width: 0; }
.pw-toggle {
  min-width: 44px; min-height: 44px; padding: 0 12px; flex: 0 0 auto;
  border: 1px solid var(--line); border-radius: var(--qm-radius-md); background: transparent;
  color: var(--ink-2); font-size: var(--qm-text-sm); font-weight: 600;
}
@media (max-height: 620px) {
  .login:has(.signup) .logo { width: 44px; height: 44px; margin-bottom: 6px; }
  .login:has(.signup) .or { margin: 10px 0; }
}
</style>
