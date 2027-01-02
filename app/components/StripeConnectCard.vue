<script setup lang="ts">
// Online payments (Stripe Connect, Standard): owner/admin only. The parent
// renders this only for people who can manage the company. Display state comes
// from the shared helper (utils/stripeConnectStatus.ts); the account id is never
// sent to the browser. Behind the public.stripeConnect runtime flag (default off).
import { isNativeApp } from '~/utils/nativeApp'
import { waitForAuthSession } from '~/utils/authReady'
import {
  STRIPE_DASHBOARD_URL, STRIPE_EXPECTATION, STRIPE_NATIVE_NOTE,
  stripeCardVisible, stripeDisplay, type StripeStatus,
} from '~/utils/stripeConnectStatus'

const api = useApi()
const { session } = useSession()
const supabase = useSupabaseClient()
const route = useRoute()
const enabled = stripeCardVisible(useRuntimeConfig().public.stripeConnect)
const native = isNativeApp()
const status = ref<StripeStatus | null>(null)
// True from the first paint so the card is never an empty box while auth settles.
const loading = ref(enabled)
const error = ref('')
const busy = ref(false)
const offline = ref(false)

function orgId() {
  return session.member?.orgId ?? ''
}
async function load(): Promise<StripeStatus | null> {
  loading.value = true
  error.value = ''
  offline.value = false
  try {
    const id = orgId()
    if (session.member?.role === 'tech') {
      error.value = ''
      return status.value
    }
    const auth = await waitForAuthSession(supabase)
    if (!id || !auth) {
      error.value = 'Could not load Stripe status. Please try again.'
      return status.value
    }
    status.value = await api<StripeStatus>(`/api/stripe/connect/status?orgId=${encodeURIComponent(id)}`, 'GET')
  } catch {
    // Offline is not a fault: a muted note below, not the red error.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) offline.value = true
    else error.value = 'Could not load Stripe status. Please try again.'
  } finally {
    loading.value = false
  }
  return status.value
}
async function connect() {
  const id = orgId()
  if (!id) {
    error.value = 'Could not load Stripe status. Please try again.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/stripe/connect/onboard', 'POST', { orgId: id, entry: '/settings' })
    window.location.assign(url)
  } catch (err) {
    error.value = (err as Error).message
    busy.value = false
  }
}
const { handle: handleReturn } = useStripeReturn(load)
onMounted(async () => {
  if (!enabled) return
  // Stripe's "refresh" URL means the setup link expired: mint a new one (not in the native shell).
  if (route.query.stripe === 'refresh' && !native) void connect()
  else if (!(await handleReturn())) void load()
})
const display = computed(() => stripeDisplay(status.value))
</script>

<template>
  <div v-if="enabled">
    <h2 class="sec">Online Payments (Stripe) · Owners and Admins Only</h2>
    <UCard id="stripe" data-testid="stripe-card">
      <div class="grid min-h-40 content-start gap-3">
        <div v-if="loading && !status" class="grid gap-3" role="status" aria-busy="true" aria-label="Loading Stripe status" data-testid="stripe-loading">
          <p class="text-sm text-muted">Loading Stripe status…</p>
          <div class="pulse h-6 w-28" />
          <div class="pulse h-10 w-full" />
          <div class="pulse h-11 w-full sm:w-56" />
        </div>
        <template v-else-if="status">
          <div>
            <UBadge :color="display.color" :icon="display.icon" variant="subtle" size="lg" data-testid="stripe-badge">{{ display.label }}</UBadge>
          </div>
          <p class="text-sm text-toned" data-testid="stripe-copy">{{ display.copy }}</p>
          <p v-if="display.state === 'not_connected' && !native" class="text-sm text-muted" data-testid="stripe-expectation">{{ STRIPE_EXPECTATION }}</p>
          <p v-if="status.usingPlatformAccount" class="text-sm text-muted" data-testid="stripe-legacy">Using the SquatchFlow Stripe account for now.</p>
          <p v-if="native" class="text-sm text-toned" data-testid="stripe-native-note">{{ STRIPE_NATIVE_NOTE }}</p>
          <template v-else-if="display.button">
            <UButton
              v-if="display.action === 'dashboard'" size="xl" color="neutral" variant="outline" icon="i-lucide-external-link" class="min-h-11 justify-center sm:w-fit"
              :to="STRIPE_DASHBOARD_URL" target="_blank" rel="noopener noreferrer" data-testid="stripe-button"
            >{{ display.button }}</UButton>
            <UButton v-else size="xl" color="primary" class="min-h-11 justify-center sm:w-fit" :loading="busy" data-testid="stripe-button" @click="connect">{{ display.button }}</UButton>
          </template>
        </template>
        <p v-if="offline" class="text-sm text-muted" data-testid="stripe-offline">Stripe status will show when you’re back online.</p>
        <div v-else-if="error || (!loading && !status)" class="grid gap-2" role="alert" data-testid="stripe-error">
          <p class="text-sm font-semibold text-error">{{ error || 'Could not load Stripe status. Please try again.' }}</p>
          <UButton size="xl" color="neutral" variant="outline" class="min-h-11 justify-center sm:w-fit" @click="load">Try again</UButton>
        </div>
      </div>
    </UCard>
  </div>
</template>

<style scoped>
.sec { font-size: var(--qm-text-section); font-weight: 600; line-height: 1.2; margin: 24px 4px 8px; }
.pulse { border-radius: 8px; background: var(--navy-soft); animation: stripe-pulse 1.2s ease-in-out infinite; }
@keyframes stripe-pulse { 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
</style>
