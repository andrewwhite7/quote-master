<script setup lang="ts">
import {
  billingStatusLabel,
  cancelsOnLabel,
  companyHasAccess,
  graceEndsLabel,
  needsNewSubscription,
  nextBillLabel,
  shouldGrantTrial,
  inCompTrial,
  trialEndsLabel,
  type CompanyBilling,
} from '~/utils/billingAccess'
import { isNativeApp } from '~/utils/nativeApp'
import { waitForAuthSession } from '~/utils/authReady'

const native = isNativeApp()
const { session } = useSession()
const billing = useCompanyBilling()
const api = useApi()
const supabase = useSupabaseClient()
const row = ref<CompanyBilling | null>(null)
const ready = ref(false)
const missing = ref(false)
const priceLabel = ref<string | null>(null)
const trialDays = ref<number | null>(null)
const busy = ref<'sub' | 'portal' | ''>('')
const error = ref('')

const trialLine = computed(() => trialEndsLabel(row.value))
const billLine = computed(() => nextBillLabel(row.value))
const cancelsLine = computed(() => cancelsOnLabel(row.value))
const badgeColor = computed(() => {
  if (inCompTrial(row.value) || row.value?.comped || row.value?.status === 'active' || row.value?.status === 'trialing') return 'success' as const
  if (row.value?.status === 'past_due' || row.value?.status === 'unpaid' || row.value?.status === 'paused') return 'warning' as const
  return 'neutral' as const
})
const graceLine = computed(() => (row.value && companyHasAccess(row.value) ? graceEndsLabel(row.value) : null))
const showSubscribe = computed(() => needsNewSubscription(row.value))
const showPortal = computed(() => !!row.value?.stripeCustomerId)
const portalLabel = computed(() => 'Manage billing')
const trialOffer = computed(() => {
  if (trialDays.value == null || !showSubscribe.value) return null
  return shouldGrantTrial(row.value, trialDays.value)
})

async function load() {
  ready.value = false
  missing.value = false
  error.value = ''
  try {
    // Techs cannot manage billing. Skip the status calls that return 403.
    if (session.member?.role === 'tech') {
      missing.value = true
      return
    }
    // The first visit can mount this card before the auth client has restored
    // the session. Reading then comes back empty and the card stays blank.
    const orgId = session.member?.orgId
    const auth = await waitForAuthSession(supabase)
    if (!orgId || !auth) {
      missing.value = true
      return
    }
    const read = await billing.read(orgId, true)
    if (!read.ok) {
      missing.value = true
      return
    }
    row.value = read.row
    if (native) return
    try {
      const summary = await api<{ priceLabel: string | null, trialDays: number }>(`/api/billing/summary?orgId=${orgId}`, 'GET')
      priceLabel.value = summary.priceLabel
      trialDays.value = summary.trialDays
    } catch {
      priceLabel.value = null
    }
  } catch {
    missing.value = true
  } finally {
    ready.value = true
  }
}

onMounted(load)
onMounted(() => addEventListener('pageshow', (e: PageTransitionEvent) => { if (e.persisted) busy.value = '' }))

async function subscribe() {
  const orgId = session.member?.orgId
  if (busy.value || !orgId) return
  busy.value = 'sub'
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-checkout-session', 'POST', { orgId })
    location.href = url
  } catch (e) {
    busy.value = ''
    error.value = (e as Error).message
  }
}

async function portal() {
  const orgId = session.member?.orgId
  if (busy.value || !orgId) return
  busy.value = 'portal'
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-portal-session', 'POST', { orgId })
    location.href = url
  } catch (e) {
    busy.value = ''
    error.value = (e as Error).message
  }
}
</script>

<template>
  <UCard>
    <div v-if="!ready" class="grid gap-2" role="status" aria-busy="true" aria-label="Loading billing" data-testid="billing-loading">
      <p class="text-sm text-muted">Loading billing…</p>
      <span class="skel" />
      <span class="skel short" />
    </div>
    <div v-else-if="missing" class="grid gap-3" role="alert" data-testid="billing-error">
      <p class="text-sm font-semibold text-error">Billing status isn’t available right now.</p>
      <UButton size="xl" color="neutral" variant="outline" class="min-h-11 w-fit" @click="load">Try again</UButton>
    </div>
    <div v-else-if="native" class="grid gap-3">
      <div class="flex flex-wrap items-center gap-2">
        <strong class="block text-lg">Subscription</strong>
        <UBadge :color="badgeColor" variant="subtle">{{ billingStatusLabel(row) }}</UBadge>
      </div>
    </div>
    <div v-else class="grid gap-3">
      <div>
        <div class="flex flex-wrap items-center gap-2">
          <strong class="block text-lg tabular-nums">{{ priceLabel || 'Subscription' }}</strong>
          <UBadge :color="badgeColor" variant="subtle">{{ billingStatusLabel(row) }}</UBadge>
        </div>
        <div v-if="trialLine" class="text-sm text-muted">{{ trialLine }}</div>
        <div v-if="cancelsLine" class="text-sm text-muted">{{ cancelsLine }}</div>
        <div v-else-if="billLine" class="text-sm text-muted">{{ billLine }}</div>
        <div v-if="graceLine" class="text-sm text-muted">{{ graceLine }}</div>
        <p v-if="row?.comped" class="mt-2 text-sm text-muted">No payment is due.</p>
        <p v-else-if="trialOffer" class="mt-2 text-sm text-muted">
          First subscription includes a {{ trialOffer }}-day free trial. A card is required. Cancel during the trial and you won’t be charged.
        </p>
        <p v-else-if="row?.status === 'trialing'" class="mt-2 text-sm text-muted">
          You won’t be charged until the trial ends. Cancel anytime before then at no cost.
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <UButton v-if="showSubscribe" size="xl" :loading="busy === 'sub'" @click="subscribe">Subscribe</UButton>
        <UButton v-if="showPortal" size="xl" color="neutral" variant="outline" :loading="busy === 'portal'" @click="portal">{{ portalLabel }}</UButton>
      </div>
      <p v-if="error" class="text-sm font-semibold text-error" role="alert">{{ error }}</p>
    </div>
  </UCard>
</template>

<style scoped>
.skel { display: block; height: 16px; border-radius: 8px; background: var(--navy-soft); }
.skel.short { width: 55%; }
</style>
