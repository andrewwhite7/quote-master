<script setup lang="ts">
import { computed } from 'vue'
import { normalizeFinancingApplicationUrl, showFinancingApplyCta } from '~/utils/financing'

const props = defineProps<{
  href?: string
  totals?: Array<number | null | undefined>
}>()

const safeHref = computed(() => normalizeFinancingApplicationUrl(props.href))
const visible = computed(() => showFinancingApplyCta({ href: safeHref.value, totals: props.totals }))
</script>

<template>
  <a
    v-if="visible"
    class="btn primary financing-apply no-print"
    :href="safeHref"
    target="_blank"
    rel="noopener noreferrer"
    data-testid="financing-apply"
  >Apply for financing</a>
</template>

<style scoped>
.financing-apply {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  min-width: 48px;
  padding: 0 18px;
  border-radius: 12px;
  font-size: 16px;
  font-weight: 700;
  text-decoration: none;
  text-align: center;
  white-space: normal;
  line-height: 1.25;
}
</style>
