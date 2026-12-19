<script setup lang="ts">
import type { LineItem } from '~/utils/types'
import { discountProblem } from '../../shared/utils/linePricing'

const props = defineProps<{ line: LineItem }>()
const problem = computed(() => discountProblem(props.line))
</script>

<template>
  <div class="discount">
    <button v-if="!line.discount" type="button" class="btn ghost sm" @click="line.discount = { type: 'percent', value: 0 }">+ Discount</button>
    <template v-else>
      <strong>Discount</strong>
      <select v-model="line.discount.type" class="input" aria-label="Discount type">
        <option value="percent">%</option>
        <option value="amount">$ off line</option>
      </select>
      <input v-model.number="line.discount.value" type="number" min="0" step="0.01" inputmode="decimal" class="input" :aria-label="'Discount for ' + line.name" :aria-invalid="!!problem">
      <button type="button" class="btn ghost sm" aria-label="Remove discount" @click="delete line.discount">Remove</button>
      <span v-if="problem" role="alert">{{ problem }}</span>
    </template>
  </div>
</template>

<style scoped>
.discount { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; flex-basis: 100%; font-size: 14px; }
.input { width: 98px; }
[role=alert] { color: var(--red); }
</style>
