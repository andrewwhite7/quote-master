<script setup lang="ts">
import { money } from '~/utils/helpers'
import { financingTerms, type FinancingTerm } from '~/utils/financing'

defineProps<{ total: number, months?: FinancingTerm }>()
</script>

<template>
  <span v-if="months && financingTerms.includes(months) && total > 0" class="block text-sm font-normal">
    or ~{{ money(Math.round(total / months)) }}/mo with financing
  </span>
</template>
