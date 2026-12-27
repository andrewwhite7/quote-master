<script setup lang="ts">
import { App as CapApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { closeStore, useStore } from '~/composables/useStore'
import { companyHasAccess, paywallAction, paywallTerms, type CompanyBilling } from '~/utils/billingAccess'
import { fetchCompanyPlan } from '~/utils/fetchCompanyPlan'
import { planScreenAfterCheck } from '~/utils/nativePlanStatus'
import { isNativeApp } from '~/utils/nativeApp'

// Native: #247's status screen only. No Subscribe, Manage billing, price, or link.
// Web: the company paywall.
definePageMeta({ layout: false, colorMode: 'light' })

const native = isNativeApp()

const { session, load, signOut } = useSession()
const multiCompany = computed(() => session.memberships.length > 1)
const billing = useCompanyBilling()
const api = useApi()
const route = useRoute()
const router = useRouter()
const supabase = useSupabaseClient()

const busy = ref(false)
const error = ref('')
const confirming = ref(false)
const awaitingConfirm = ref(route.query.subscribed === '1')
const summary = ref<'loading' | 'ready' | 'error'>('loading')
const priceLabel = ref<string | null>(null)
const trialDays = ref<number | null>(null)
const row = ref<CompanyBilling | null>(null)

const manager = computed(() => session.member?.role === 'owner' || session.member?.role === 'admin')
const action = computed(() => paywallAction(row.value))
const terms = computed(() => paywallTerms(priceLabel.value, trialDays.value, row.value))
const subscribeDisabled = computed(() => busy.value || confirming.value || awaitingConfirm.value || summary.value === 'loading')

const showing = ref(false)
const checking = ref(native)
const note = ref('')
let generation = 0
let resumeHandle: PluginListenerHandle | undefined

async function recheck() {
  if (!native) return
  const gen = ++generation
  checking.value = true
  note.value = ''
  const member = session.member ?? await load()
  if (gen !== generation) return
  if (!member) {
    checking.value = false
    await router.replace('/login')
    return
  }
  const check = await fetchCompanyPlan(supabase, member.orgId)
  if (gen !== generation) return
  checking.value = false
  const next = planScreenAfterCheck(check, showing.value)
  if (next === 'home') {
    await router.replace('/')
    return
  }
  const wasShowing = showing.value
  showing.value = true
  if (check.state === 'unknown') {
    note.value = navigator.onLine
      ? 'Couldn’t check the plan. Try again in a moment.'
      : 'Offline. Try again with signal.'
  } else if (wasShowing) {
    note.value = 'The plan is still inactive.'
  }
}

async function allowed(): Promise<boolean> {
  const member = session.member
  if (!member) return false
  const read = await billing.read(member.orgId, true)
  if (read.ok) row.value = read.row
  return companyHasAccess(read.ok ? read.row : billing.cached(member.orgId))
}

async function loadSummary() {
  const member = session.member
  if (!manager.value || !member) {
    summary.value = 'ready'
    return
  }
  summary.value = 'loading'
  error.value = ''
  try {
    const result = await api<{ priceLabel: string | null, trialDays: number }>(`/api/billing/summary?orgId=${member.orgId}`, 'GET')
    priceLabel.value = result.priceLabel
    trialDays.value = result.trialDays
    summary.value = 'ready'
  } catch {
    priceLabel.value = null
    trialDays.value = null
    summary.value = 'ready'
  }
}

async function confirmSubscription() {
  confirming.value = true
  error.value = ''
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    if (await allowed()) {
      await router.replace('/')
      return
    }
  }
  confirming.value = false
}

async function openBilling() {
  if (native) {
    void recheck()
    return
  }
  if (await allowed()) {
    await router.replace('/')
    return
  }
  await loadSummary()
  if (awaitingConfirm.value) await confirmSubscription()
}

onMounted(async () => {
  if (native) {
    void CapApp.addListener('resume', () => { void recheck() }).then((handle) => {
      resumeHandle = handle
    })
  }
  await openBilling()
})

watch(() => session.member?.orgId, async (orgId, prev) => {
  if (!orgId || orgId === prev) return
  await openBilling()
})

function onPageShow(e: PageTransitionEvent) {
  if (e.persisted) busy.value = false
}
onMounted(() => { if (!native) addEventListener('pageshow', onPageShow) })
onUnmounted(() => {
  if (native) {
    generation += 1
    void resumeHandle?.remove()
    return
  }
  removeEventListener('pageshow', onPageShow)
})

const code = ref('')
const redeemed = ref(false)
const redeeming = ref(false)

async function redeem() {
  const member = session.member
  if (!member || !manager.value || busy.value || confirming.value || !code.value.trim()) return
  busy.value = redeeming.value = true
  error.value = ''
  try {
    const result = await api<{ comped: true } | { url: string }>('/api/billing/redeem-code', 'POST', { orgId: member.orgId, code: code.value.trim() })
    if ('url' in result) {
      location.href = result.url
      return
    }
    code.value = ''
    billing.rememberComp(member.orgId)
    redeemed.value = true
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = redeeming.value = false
  }
}

async function subscribe() {
  const member = session.member
  if (!member || subscribeDisabled.value || action.value !== 'subscribe') return
  busy.value = true
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-checkout-session', 'POST', { orgId: member.orgId })
    location.href = url
  } catch (e) {
    busy.value = false
    error.value = (e as Error).message
  }
}

async function openPortal() {
  const member = session.member
  if (!member || busy.value || confirming.value) return
  busy.value = true
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-portal-session', 'POST', { orgId: member.orgId, returnTo: 'billing' })
    location.href = url
  } catch (e) {
    busy.value = false
    error.value = (e as Error).message
  }
}

async function doSignOut() {
  // Read the live store here: CompanySwitcher can replace it while this page stays mounted.
  const liveSync = () => {
    try { return useStore().sync } catch { return null }
  }
  if (native) {
    try {
      const sync = liveSync()
      if (sync) {
        await sync.run()
        if (sync.status.pending && !confirm(`${sync.status.pending} change(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?`)) return
        closeStore(true)
      }
    } catch {
      // Store never started. Still sign out.
    }
    await signOut()
    await router.replace('/login')
    return
  }
  if (busy.value) return
  const sync = liveSync()
  if (sync) {
    await sync.run()
    if (sync.status.pending && !confirm(`${sync.status.pending} change(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?`)) return
    closeStore(true)
  }
  await signOut()
  await router.replace('/login')
}
</script>

<template>
  <div v-if="native" class="wrap" data-testid="subscription-on-web">
    <div class="box" :aria-busy="checking">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <template v-if="showing">
        <h1>Your company’s SquatchFlow plan is inactive</h1>
        <p class="lead">An account owner can manage it from the SquatchFlow website.</p>
      </template>
      <template v-else>
        <h1>Checking the plan</h1>
        <p class="lead">Looking up this company’s SquatchFlow plan.</p>
      </template>
      <p v-if="note" class="note" role="status">{{ note }}</p>
      <!-- No link, no URL, no price — Apple 3.1.3(c). -->
      <div class="actions">
        <button class="btn primary block" type="button" :disabled="checking" @click="recheck">
          {{ checking ? 'Checking…' : 'Check again' }}
        </button>
        <CompanySwitcher v-if="multiCompany" />
        <button class="btn block" type="button" @click="doSignOut">Sign out</button>
      </div>
    </div>
  </div>
  <div v-else-if="redeemed" class="gate">
    <div class="box">
      <h1>Access granted</h1>
      <p class="lead" role="status">No payment is due.</p>
      <NuxtLink to="/" class="btn primary block big">Continue</NuxtLink>
    </div>
  </div>
  <div v-else class="gate" data-testid="paywall">
    <div class="box" :aria-busy="busy || confirming || summary === 'loading'">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <h1>Subscription needed</h1>
      <p v-if="manager && action === 'portal'" class="lead">Your company’s quotes, jobs, and customers are still saved. Update the payment method to keep using the app.</p>
      <p v-else-if="manager" class="lead">Your company’s quotes, jobs, and customers are still saved.</p>
      <p v-else class="lead">Ask your owner to renew. Your company’s work is still saved.</p>

      <div v-if="manager" class="offer">
        <template v-if="summary === 'loading'">
          <span class="skel price-skel" />
          <span class="skel line-skel" />
        </template>
        <template v-else>
          <p v-if="priceLabel" class="price">{{ priceLabel }}</p>
          <p v-if="action === 'subscribe' && terms" class="muted">{{ terms }}</p>
          <button v-if="action === 'subscribe' && !priceLabel" type="button" class="retry" @click="loadSummary">Retry</button>
        </template>
      </div>

      <form v-if="manager" class="actions" @submit.prevent="redeem">
        <label for="comp-code">Have a code?</label>
        <input id="comp-code" v-model="code" autocomplete="off" maxlength="128" :disabled="busy" required>
        <button type="submit" class="btn block" :disabled="busy || confirming || !code.trim()">
          {{ redeeming ? 'Redeeming…' : 'Redeem code' }}
        </button>
      </form>
      <p v-if="confirming" class="note" role="status">Confirming your subscription…</p>
      <p v-else-if="awaitingConfirm" class="note" role="status">We haven’t confirmed the subscription yet.</p>
      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <div class="actions">
        <button
          v-if="manager && action === 'portal'"
          class="btn primary block big"
          type="button"
          :disabled="busy || confirming"
          @click="openPortal"
        >{{ busy && !redeeming ? 'Opening…' : 'Manage billing' }}</button>
        <button
          v-else-if="manager && !awaitingConfirm"
          class="btn primary block big"
          type="button"
          :disabled="subscribeDisabled"
          @click="subscribe"
        >
          <span v-if="busy && !redeeming" class="spinner" aria-hidden="true" />
          {{ busy && !redeeming ? 'Starting…' : 'Subscribe' }}
        </button>
        <button v-if="manager && awaitingConfirm && !confirming" :disabled="busy" class="btn primary block big" type="button" @click="confirmSubscription">Check again</button>
        <CompanySwitcher v-if="multiCompany" />
        <button class="btn block big" type="button" :disabled="busy" @click="doSignOut">Sign out</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
#comp-code { padding: 12px; border: 1px solid #94a3b8; border-radius: 8px; font-size: 16px; width: 100%; }
.wrap {
  min-height: 100vh; min-height: 100dvh; display: grid; place-items: center;
  padding: calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);
  background: linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
}
.wrap .box {
  width: 100%; max-width: 420px; background: var(--color-surface);
  border-radius: 24px; padding: 32px 24px 24px; box-shadow: var(--qm-shadow-lg);
  display: grid; gap: 12px;
}
.wrap .logo { display: block; margin: 0 auto; border-radius: var(--qm-radius-lg); }
.wrap h1 { text-align: center; font-size: var(--qm-text-3xl); font-weight: 800; margin: 0; }
.wrap .lead { text-align: center; margin: 0; line-height: 1.45; color: var(--ink-2); }
.gate {
  min-height: 100vh; min-height: 100dvh; display: grid; place-items: center;
  padding: calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);
  background:
    repeating-linear-gradient(180deg, transparent 0 46px, rgba(255, 255, 255, .035) 46px 48px),
    linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
}
.box { width: 100%; max-width: 420px; background: var(--color-surface); border-radius: 24px; padding: 32px 24px 24px; box-shadow: var(--qm-shadow-lg); display: grid; gap: 12px; }
.logo { display: block; margin: 0 auto; border-radius: var(--qm-radius-lg); }
h1 { text-align: center; font-size: var(--qm-text-3xl); font-weight: 800; margin: 0; }
.lead { text-align: center; margin: 0; line-height: 1.45; }
.offer { min-height: 112px; display: grid; gap: 8px; align-content: center; }
.price { text-align: center; margin: 0; font-size: 26px; font-weight: 800; font-variant-numeric: tabular-nums; line-height: 1.2; }
.muted { text-align: center; margin: 0; color: var(--ink-2); line-height: 1.45; }
.note { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--ui-bg-muted); color: var(--ink-2); font-weight: 600; line-height: 1.4; text-align: center; }
.err { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; line-height: 1.4; }
.actions { display: grid; gap: 12px; margin-top: 8px; }
.big { min-height: 52px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
.skel { display: block; border-radius: 8px; background: var(--ui-bg-muted); }
.price-skel { height: 28px; width: 58%; margin: 0 auto; }
.line-skel { height: 16px; width: 86%; margin: 0 auto; }
.retry { justify-self: center; min-height: 44px; padding: 0 12px; border: 0; background: none; color: var(--blue); font-weight: 600; }
.spinner { width: 18px; height: 18px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: spin .7s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
