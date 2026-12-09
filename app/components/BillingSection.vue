<script setup lang="ts">
import {
  billingStatusLabel,
  companyHasAccess,
  graceEndsLabel,
  needsNewSubscription,
  nextBillLabel,
  shouldGrantTrial,
  trialEndsLabel,
  type CompanyBilling,
} from '~/utils/billingAccess'

const { session } = useSession()
const billing = useCompanyBilling()
const api = useApi()
const me = session.member!
const row = ref<CompanyBilling | null>(null)
const ready = ref(false)
const missing = ref(false)
const priceLabel = ref<string | null>(null)
const trialDays = ref<number | null>(null)
const busy = ref<'sub' | 'portal' | ''>('')
const error = ref('')

const trialLine = computed(() => trialEndsLabel(row.value))
const billLine = computed(() => nextBillLabel(row.value))
const graceLine = computed(() => (row.value && companyHasAccess(row.value) ? graceEndsLabel(row.value) : null))
const showSubscribe = computed(() => needsNewSubscription(row.value))
const showPortal = computed(() => !!row.value?.stripeCustomerId)
const portalLabel = computed(() => (row.value?.status === 'past_due' || row.value?.status === 'unpaid' ? 'Update payment' : 'Manage or cancel'))
const trialOffer = computed(() => {
  if (trialDays.value == null || !showSubscribe.value) return null
  return shouldGrantTrial(row.value, trialDays.value)
})

onMounted(async () => {
  const read = await billing.read(me.orgId, true)
  ready.value = true
  if (!read.ok) {
    missing.value = true
    return
  }
  row.value = read.row
  try {
    const summary = await api<{ priceLabel: string | null, trialDays: number }>(`/api/billing/summary?orgId=${me.orgId}`, 'GET')
    priceLabel.value = summary.priceLabel
    trialDays.value = summary.trialDays
  } catch {
    // The price is display-only. Status still comes from the billing row.
  }
})

async function subscribe() {
  if (busy.value) return
  busy.value = 'sub'
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-checkout-session', 'POST', { orgId: me.orgId })
    location.href = url
  } catch (e) {
    busy.value = ''
    error.value = (e as Error).message
  }
}

async function portal() {
  if (busy.value) return
  busy.value = 'portal'
  error.value = ''
  try {
    const { url } = await api<{ url: string }>('/api/billing/create-portal-session', 'POST', { orgId: me.orgId })
    location.href = url
  } catch (e) {
    busy.value = ''
    error.value = (e as Error).message
  }
}
</script>

<template>
  <UCard>
    <div v-if="!ready" class="text-sm text-muted">Loading billing…</div>
    <div v-else-if="missing" class="text-sm text-muted">Billing status isn’t available right now.</div>
    <div v-else class="grid gap-3">
      <div>
        <strong class="block">{{ row?.comped ? 'Covered' : (priceLabel || 'Monthly plan') }}</strong>
        <div class="text-sm text-muted">Status: {{ billingStatusLabel(row) }}</div>
        <div v-if="trialLine" class="text-sm text-muted">{{ trialLine }}</div>
        <div v-if="billLine" class="text-sm text-muted">{{ billLine }}</div>
        <div v-if="graceLine" class="text-sm text-muted">{{ graceLine }}</div>
        <p v-if="row?.comped" class="mt-2 text-sm text-muted">This company is covered. No payment is due.</p>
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
