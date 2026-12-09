<script setup lang="ts">
import { closeStore } from '~/composables/useStore'
import { companyHasAccess, shouldGrantTrial } from '~/utils/billingAccess'

definePageMeta({ layout: false, colorMode: 'light' })

const { session, signOut } = useSession()
const billing = useCompanyBilling()
const api = useApi()
const route = useRoute()
const router = useRouter()

const busy = ref(false)
const error = ref('')
const confirming = ref(route.query.subscribed === '1')
const priceLabel = ref<string | null>(null)
const trialDays = ref<number | null>(null)
const hadSubscription = ref(false)

const manager = computed(() => session.member?.role === 'owner' || session.member?.role === 'admin')
const trialOffer = computed(() => (trialDays.value == null ? null : shouldGrantTrial({ hadSubscription: hadSubscription.value }, trialDays.value)))

async function allowed(): Promise<boolean> {
  const member = session.member
  if (!member) return false
  const read = await billing.read(member.orgId, true)
  if (read.ok) hadSubscription.value = read.row?.hadSubscription === true
  return companyHasAccess(read.ok ? read.row : billing.cached(member.orgId))
}

onMounted(async () => {
  if (await allowed()) {
    await router.replace('/')
    return
  }
  const member = session.member
  if (manager.value && member) {
    try {
      const summary = await api<{ priceLabel: string | null, trialDays: number }>(`/api/billing/summary?orgId=${member.orgId}`, 'GET')
      priceLabel.value = summary.priceLabel
      trialDays.value = summary.trialDays
    } catch {
      // Subscribe still works. The price shows once the plan can be read.
    }
  }
  if (!confirming.value) return
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    if (await allowed()) {
      await router.replace('/')
      return
    }
  }
  confirming.value = false
  error.value = 'Still confirming the subscription. This page will open the app as soon as it goes through.'
})

async function subscribe() {
  const member = session.member
  if (!member || busy.value) return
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

async function doSignOut() {
  closeStore(true)
  await signOut()
  await router.replace('/login')
}
</script>

<template>
  <div class="gate" data-testid="paywall">
    <div class="box">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <h1>Subscription needed</h1>
      <p v-if="manager" class="lead">Your company’s quotes, jobs, and customers are still saved. Subscribe to keep using the app.</p>
      <template v-else>
        <p class="lead">Ask your owner to renew.</p>
        <p class="muted">Your company’s work is still saved. An owner or admin can renew it.</p>
      </template>

      <p v-if="manager && priceLabel" class="price">{{ priceLabel }}</p>
      <p v-if="manager && trialOffer" class="muted">
        {{ trialOffer }}-day free trial. A card is required. You won’t be charged until the trial ends, and canceling during the trial costs nothing.
      </p>
      <p v-if="confirming" class="muted" role="status">Confirming your subscription…</p>
      <p v-if="error" class="err" role="alert">{{ error }}</p>

      <button v-if="manager" class="btn primary block big" type="button" :disabled="busy" @click="subscribe">
        {{ busy ? 'Starting…' : 'Subscribe' }}
      </button>
      <button class="btn block big" type="button" @click="doSignOut">Sign out</button>
    </div>
  </div>
</template>

<style scoped>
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
.price { text-align: center; margin: 0; font-size: var(--qm-text-xl); font-weight: 800; }
.muted { text-align: center; margin: 0; color: var(--ink-2); line-height: 1.45; }
.err { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; line-height: 1.4; }
.big { min-height: 52px; font-size: var(--qm-text-lg); border-radius: var(--qm-radius-lg); }
</style>
