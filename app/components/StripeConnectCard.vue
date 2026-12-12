<script setup lang="ts">
// Online payments (Stripe Connect, Standard): owner/admin only. The parent
// renders this only for people who can manage the company. Shows booleans-derived
// state; the account id is never sent to the browser.
type StripeState = 'not_connected' | 'incomplete' | 'ready' | 'restricted'
interface StripeStatus { state: StripeState, chargesEnabled: boolean, payoutsEnabled: boolean, detailsSubmitted: boolean, usingPlatformAccount: boolean }

const api = useApi()
const { session } = useSession()
const orgId = session.member!.orgId
const route = useRoute()
const status = ref<StripeStatus | null>(null)
const loading = ref(false)
const error = ref('')
const busy = ref(false)
const returned = computed(() => route.query.stripe === 'return')

async function load() {
  loading.value = true
  error.value = ''
  try {
    status.value = await api<StripeStatus>(`/api/stripe/connect/status?orgId=${encodeURIComponent(orgId)}`, 'GET')
  } catch (err) {
    error.value = (err as Error).message
  } finally {
    loading.value = false
  }
}
async function connect() {
  busy.value = true
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/stripe/connect/onboard', 'POST', { orgId })
    window.location.assign(url)
  } catch (err) {
    error.value = (err as Error).message
    busy.value = false
  }
}
onMounted(() => {
  // Stripe's "refresh" URL means the setup link expired: mint a new one.
  if (route.query.stripe === 'refresh') void connect()
  else void load()
})
const copy = computed(() => {
  const st = status.value?.state
  if (st === 'ready') return { badge: 'Connected', color: 'success' as const, text: 'Customers can pay invoices by card. Payments go straight to your bank account.', button: 'Open Stripe Dashboard' }
  if (st === 'incomplete' || st === 'restricted') return { badge: 'Setup incomplete', color: 'warning' as const, text: 'Stripe needs a few more details before you can take card payments.', button: 'Continue setup' }
  return { badge: 'Not connected', color: 'neutral' as const, text: 'Connect your Stripe account so customers can pay invoices by card. Payments go straight to your bank account.', button: 'Connect Stripe' }
})
</script>

<template>
  <div>
    <h2 class="sec">Online Payments (Stripe)</h2>
    <UCard data-testid="stripe-card">
      <div class="grid min-h-40 content-start gap-3">
        <p v-if="returned" class="text-sm text-muted" role="status" data-testid="stripe-return-note">Welcome back. Checking your Stripe account…</p>
        <div v-if="loading && !status" class="grid gap-3" role="status" aria-label="Loading Stripe status" data-testid="stripe-loading">
          <div class="h-6 w-28 animate-pulse rounded bg-elevated" />
          <div class="h-10 w-full animate-pulse rounded bg-elevated" />
          <div class="h-11 w-full animate-pulse rounded bg-elevated sm:w-56" />
        </div>
        <template v-else-if="status">
          <div><UBadge :color="copy.color" variant="subtle" size="lg" data-testid="stripe-badge">{{ copy.badge }}</UBadge></div>
          <p class="text-sm text-toned" data-testid="stripe-copy">{{ copy.text }}</p>
          <p v-if="status.usingPlatformAccount" class="text-sm text-muted" data-testid="stripe-legacy">Using the SquatchFlow Stripe account for now.</p>
          <UButton
            v-if="status.state === 'ready'" size="xl" color="neutral" variant="outline" icon="i-lucide-external-link" class="min-h-11 justify-center sm:w-fit"
            to="https://dashboard.stripe.com" target="_blank" rel="noopener noreferrer" data-testid="stripe-button"
          >Open Stripe Dashboard</UButton>
          <UButton v-else size="xl" color="primary" class="min-h-11 justify-center sm:w-fit" :loading="busy" data-testid="stripe-button" @click="connect">{{ copy.button }}</UButton>
        </template>
        <div v-if="error" class="grid gap-2" role="alert" data-testid="stripe-error">
          <p class="text-sm font-semibold text-error">{{ error }}</p>
          <UButton size="xl" color="neutral" variant="outline" class="min-h-11 justify-center sm:w-fit" @click="load">Try again</UButton>
        </div>
      </div>
    </UCard>
  </div>
</template>

<style scoped>
.sec { font-size: var(--qm-text-section); font-weight: 600; line-height: 1.2; margin: 24px 4px 8px; }
</style>
