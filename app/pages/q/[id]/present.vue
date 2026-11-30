<script setup lang="ts">
// Hand-the-iPad-over view. Approval and signature save straight onto the quote.
import { toShared } from '~/utils/share'

definePageMeta({ layout: false })

const route = useRoute()
const { state } = useStore()
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))
const shared = computed(() => q.value && toShared(q.value, state.settings))

function approve(p: { optionId: string, addOnIds: string[], total: number, signedName: string, signature?: string }) {
  const quote = q.value!
  quote.addOns.forEach((a) => (a.selected = p.addOnIds.includes(a.id)))
  quote.approval = { ...p, at: new Date().toISOString() }
  quote.status = 'approved'
}
</script>

<template>
  <div v-if="q && shared">
    <QuoteDocument :quote="shared" mode="device" :approved="q.approval" @approve="approve">
      <template #corner>
        <NuxtLink :to="`/q/${q.id}`" class="exit no-print" aria-label="Back to editor">✕</NuxtLink>
      </template>
    </QuoteDocument>
  </div>
</template>

<style scoped>
.exit {
  width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; flex: 0 0 44px;
  background: rgba(255, 255, 255, .12); color: rgba(255, 255, 255, .7); font-size: 13px;
}
</style>
