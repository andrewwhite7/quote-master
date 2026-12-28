<script setup lang="ts">
import { computed } from 'vue'
import { financingTerms, formatFinancingLine, type FinancingPreviewTerms, type FinancingTerm } from '~/utils/financing'

const props = defineProps<{
  total: number
  months?: FinancingTerm
  apr?: number
  aprMax?: number
  /** Mobile dock: monthly amount only, no term/APR tail. */
  compact?: boolean
}>()

const terms = computed<FinancingPreviewTerms | undefined>(() => {
  if (!props.months || !financingTerms.includes(props.months) || !(props.total > 0)) return undefined
  const apr = props.apr ?? 0
  const aprMax = props.aprMax
  return aprMax != null && aprMax > apr ? { months: props.months, apr, aprMax } : { months: props.months, apr }
})
const line = computed(() => terms.value ? formatFinancingLine(props.total, terms.value) : '')
const amountPart = computed(() => {
  const match = line.value.match(/^(?:from )?~\$[\d,]+\/mo/)
  return match ? match[0] : line.value
})
const termPart = computed(() => line.value.slice(amountPart.value.length))
</script>

<template>
  <span v-if="line" class="financing-preview tabular-nums" :class="{ compact }">
    <strong class="fin-amt">{{ amountPart }}</strong><span v-if="!compact" class="fin-term">{{ termPart }}</span>
  </span>
</template>

<style scoped>
.financing-preview {
  display: block;
  margin: 6px 0 0;
  font-size: var(--text-md);
  font-weight: 500;
  line-height: 1.35;
  letter-spacing: 0;
  overflow-wrap: break-word;
  font-variant-numeric: tabular-nums;
}
.fin-amt { font-weight: 700; color: inherit; }
.fin-term { font-weight: 500; opacity: .82; }
</style>
