<script setup lang="ts">
import { TRADE_OPTIONS, type Trade } from '~/utils/trade'

const props = defineProps<{
  modelValue: Trade | '' | null
  name: string
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [Trade] }>()

function pick(value: Trade) {
  if (props.disabled) return
  emit('update:modelValue', value)
}
</script>

<template>
  <fieldset class="trade" :disabled="disabled">
    <legend>What kind of work do you do?</legend>
    <label
      v-for="opt in TRADE_OPTIONS"
      :key="opt.value"
      class="trade-opt"
      :class="{ on: modelValue === opt.value }"
    >
      <input
        type="radio"
        :name="name"
        :value="opt.value"
        :checked="modelValue === opt.value"
        :disabled="disabled"
        :data-testid="name === 'trade' ? `trade-${opt.value}` : `settings-trade-${opt.value}`"
        @change="pick(opt.value)"
      >
      <span>
        <strong>{{ opt.label }}</strong>
        <small>{{ opt.hint }}</small>
      </span>
    </label>
  </fieldset>
</template>

<style scoped>
.trade { border: 0; margin: 0; padding: 0; display: grid; gap: 8px; }
.trade legend { font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2, var(--ui-text-muted)); margin: 0 0 6px 2px; padding: 0; }
.trade-opt { display: flex; gap: 12px; align-items: flex-start; min-height: 48px; padding: 10px 12px; border: 1px solid var(--line, var(--ui-border)); border-radius: 12px; cursor: pointer; }
.trade-opt.on { border-color: var(--ui-primary); background: var(--navy-soft, var(--ui-bg-elevated)); }
.trade-opt input { width: 22px; height: 22px; margin-top: 2px; flex: 0 0 auto; }
.trade-opt strong { display: block; }
.trade-opt small { display: block; color: var(--ink-3, var(--ui-text-muted)); font-weight: 500; line-height: 1.35; margin-top: 2px; }
.trade:disabled .trade-opt { cursor: default; }
</style>
