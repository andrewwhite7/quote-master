<script setup lang="ts">
// Hand-the-iPad-over view. Approval and signature save straight onto the quote.
import { toShared } from '~/utils/share'
import { hashOf } from '~/utils/esign'
import { isExpired } from '~/utils/expiry'
import type { ApprovePayload } from '~/components/QuoteDocument.vue'

definePageMeta({ layout: false })

const route = useRoute()
const { state } = useStore()
const agreement = useAgreement()
const expired = computed(() => !!q.value && isExpired(q.value.createdAt, state.settings.validDays))
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))
const shared = computed(() => q.value && toShared(q.value, state.settings))

// Works offline: the signed record is kept on the quote and uploads with it.
async function approve(p: ApprovePayload) {
  const quote = q.value!
  const hash = await hashOf(shared.value)
  quote.addOns.forEach((a) => (a.selected = p.addOnIds.includes(a.id)))
  quote.approval = { ...p, at: new Date().toISOString(), via: 'device', hash, userAgent: navigator.userAgent.slice(0, 400) }
  quote.status = 'approved'
  // Background: upload, then email the signed copy. Offline is fine; the editor retries.
  void agreement.deliver(quote.id)
}
</script>

<template>
  <div v-if="q && shared">
    <QuoteDocument :quote="shared" mode="device" :approved="q.approval" :expired="expired" @approve="approve">
      <template #corner>
        <NuxtLink :to="`/q/${q.id}`" class="exit no-print" aria-label="Back to editor">✕</NuxtLink>
      </template>
    </QuoteDocument>
  </div>
</template>

<style scoped>
.exit {
  width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; flex: 0 0 44px;
  background: rgba(255, 255, 255, .12); color: rgba(255, 255, 255, .7); font-size: var(--text-sm);
}
</style>
